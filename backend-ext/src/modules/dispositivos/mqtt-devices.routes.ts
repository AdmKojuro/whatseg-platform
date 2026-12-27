import { Router } from 'express'
import type { Request, Response, NextFunction } from 'express'
import { authMiddleware, requireRole } from '../../shared/middleware/auth.middleware'
import { prisma } from '../../shared/config/prisma'

const router = Router()

/**
 * DELETE /ext/mqtt-devices/devices/:compositeId
 *
 * Proxy-delete for MQTT devices that fails on the main backend due to FK
 * constraint on activaciones_dispositivo_id_fkey. Cascades the deletion:
 *   1. Finds device(s) by kind + device_id
 *   2. Deletes activaciones (FK blocker)
 *   3. Deletes the dispositivos row(s)
 *
 * compositeId format: "<kind>:<device_id>[:<channel>]"
 * e.g. "whatseg-relay:whatseg-010" or "whatseg-relay:whatseg-010:1"
 * The optional trailing :<channel> is stripped — deletion targets all channels
 * of the device (all rows sharing the same mqtt_kind + mqtt_device_id).
 */
router.delete('/devices/:compositeId', authMiddleware, requireRole('SUPERADMIN', 'ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const raw = String(req.params.compositeId)
    // Split on ':' → [kind, device_id, optional_channel]
    const parts = raw.split(':')
    if (parts.length < 2 || !parts[0] || !parts[1]) {
      res.status(400).json({ error: 'compositeId must be kind:device_id' })
      return
    }
    const kind     = parts[0]
    const deviceId = parts[1]   // ignore parts[2] (channel) — delete all channels

    const devices: { id: string }[] = await prisma.$queryRaw`
      SELECT id::text AS id FROM dispositivos
      WHERE mqtt_kind = ${kind} AND mqtt_device_id = ${deviceId}
    `

    if (devices.length === 0) {
      res.status(404).json({ error: 'Dispositivo MQTT no encontrado' })
      return
    }

    for (const d of devices) {
      await prisma.$executeRaw`
        DELETE FROM activaciones WHERE dispositivo_id::text = ${d.id}
      `
    }

    await prisma.$executeRaw`
      DELETE FROM dispositivos WHERE mqtt_kind = ${kind} AND mqtt_device_id = ${deviceId}
    `

    res.json({ ok: true, deleted: devices.length })
  } catch (err) { next(err) }
})

export default router
