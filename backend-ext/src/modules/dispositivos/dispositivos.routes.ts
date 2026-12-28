import { Router } from 'express'
import type { Request, Response, NextFunction } from 'express'
import { authMiddleware, requireRole } from '../../shared/middleware/auth.middleware'
import { prisma } from '../../shared/config/prisma'

const router = Router()

/**
 * POST /ext/dispositivos/:id/desasignar
 * Removes community assignment from a device (sets comunidad_id = NULL).
 * Mirrors the missing route in the main backend.
 */
router.post('/:id/desasignar', authMiddleware, requireRole('SUPERADMIN', 'ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params
    await prisma.$executeRawUnsafe(
      `UPDATE dispositivos SET comunidad_id = NULL, updated_at = now() WHERE id::text = $1`,
      id
    )
    res.json({ ok: true })
  } catch (err) { next(err) }
})

/**
 * PUT /ext/dispositivos/:id
 * Updates nombre, tipo, and/or comunidad_id for an already-assigned device.
 * Used by the frontend when editing a device that is already assigned to a community.
 */
router.put('/:id', authMiddleware, requireRole('SUPERADMIN', 'ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params
    const { nombre, tipo, comunidad_id } = req.body as { nombre?: string; tipo?: string; comunidad_id?: string }

    const setClauses: string[] = []
    const values: unknown[] = []
    let idx = 1

    if (nombre !== undefined) { setClauses.push(`nombre = $${idx++}`); values.push(nombre) }
    if (tipo !== undefined)   { setClauses.push(`tipo = $${idx++}`);   values.push(tipo) }
    if (comunidad_id !== undefined) {
      setClauses.push(`comunidad_id = $${idx++}::uuid`)
      values.push(comunidad_id)
      // Mark as configured once a community is assigned
      setClauses.push(`configurado = true`)
    }

    if (setClauses.length === 0) {
      res.status(400).json({ error: 'Nothing to update' })
      return
    }

    setClauses.push(`updated_at = now()`)
    values.push(id)
    await prisma.$executeRawUnsafe(
      `UPDATE dispositivos SET ${setClauses.join(', ')} WHERE id::text = $${idx}`,
      ...values
    )
    res.json({ ok: true })
  } catch (err) { next(err) }
})

/**
 * POST /ext/dispositivos/:id/probar
 * Publishes relay_on:3 to the MQTT broker for the given device.
 */
router.post('/:id/probar', authMiddleware, requireRole('SUPERADMIN', 'ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params
    const rows: { mqtt_device_id: string | null; nombre: string; online: boolean }[] =
      await prisma.$queryRaw`
        SELECT mqtt_device_id, nombre, online
        FROM dispositivos WHERE id::text = ${id}
      `
    if (rows.length === 0) { res.status(404).json({ error: 'Dispositivo no encontrado' }); return }
    const d = rows[0]
    if (!d.mqtt_device_id) { res.status(400).json({ error: 'El dispositivo no tiene mqtt_device_id configurado' }); return }
    const { publishMqtt } = await import('../../shared/services/mqtt.service')
    await publishMqtt(`whatseg/${d.mqtt_device_id}/cmd`, 'relay_on:3')
    res.json({ ok: true, nombre: d.nombre, device_id: d.mqtt_device_id, resultado: 'TEST_ENVIADO' })
  } catch (err) { next(err) }
})

/**
 * POST /ext/dispositivos/:id/desasignar-camara
 * Removes snapshot camera assignment (sets camara_id = NULL).
 */
router.post('/:id/desasignar-camara', authMiddleware, requireRole('SUPERADMIN', 'ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params
    await prisma.$executeRawUnsafe(
      `UPDATE dispositivos SET camara_id = NULL, updated_at = now() WHERE id::text = $1`,
      id
    )
    res.json({ ok: true })
  } catch (err) { next(err) }
})

export default router
