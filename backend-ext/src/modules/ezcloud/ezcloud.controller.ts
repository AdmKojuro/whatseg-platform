import type { Request, Response, NextFunction } from 'express'
import fs   from 'fs/promises'
import path from 'path'
import os   from 'os'
import { randomUUID } from 'crypto'
import { exec } from 'child_process'
import { promisify } from 'util'
import * as repo from './ezcloud.repository'
import { EzcloudClient } from './ezcloud.client'
import type { EzAlarm } from './ezcloud.client'
import { handleAlarm, processedAlarms } from './ezcloud.poller'

const execAsync = promisify(exec)

// ─── cuentas ─────────────────────────────────────────────────────────────────

export async function listarCuentasHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const cuentas = await repo.listarCuentas()
    // Ocultar app_secret en la respuesta
    const safe = cuentas.map(c => ({ ...c, app_secret: '••••••••' }))
    res.json(safe)
  } catch (err) { next(err) }
}

export async function crearCuentaHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const { nombre, app_key, app_secret, base_url } = req.body
    if (!nombre || !app_key || !app_secret)
      return res.status(400).json({ error: 'nombre, app_key y app_secret son requeridos' })
    const cuenta = await repo.crearCuenta({ nombre, app_key, app_secret, base_url })
    res.status(201).json({ ...cuenta, app_secret: '••••••••' })
  } catch (err: any) {
    if (String(err.message).includes('unique') || String(err.code) === '23505')
      return res.status(409).json({ error: 'Ya existe una cuenta con ese nombre' })
    next(err)
  }
}

export async function actualizarCuentaHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const id = req.params.id as string
    const cuenta = await repo.actualizarCuenta(id, req.body)
    res.json({ ...cuenta, app_secret: '••••••••' })
  } catch (err: any) {
    if (String(err.message) === 'Cuenta no encontrada')
      return res.status(404).json({ error: err.message })
    next(err)
  }
}

export async function eliminarCuentaHandler(req: Request, res: Response, next: NextFunction) {
  try {
    await repo.eliminarCuenta(req.params.id as string)
    res.status(204).end()
  } catch (err) { next(err) }
}

// ─── sync ─────────────────────────────────────────────────────────────────────

export async function syncHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await repo.sincronizarTodas()
    res.json(result)
  } catch (err) { next(err) }
}

// ─── stream ──────────────────────────────────────────────────────────────────

export async function streamHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const serial = req.params.serial as string
    const channel = (req.query.channel as string) ?? '1'

    const cuenta = await getCuentaForSerial(serial)
    if (!cuenta) return res.status(404).json({ error: 'Dispositivo EZCloud no encontrado' })

    const client = new EzcloudClient(cuenta.app_key, cuenta.app_secret, cuenta.base_url)
    const url = await client.getLiveUrl(serial, channel)
    res.json({ url })
  } catch (err) { next(err) }
}

// ─── snapshot ─────────────────────────────────────────────────────────────────

export async function snapshotHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const serial = req.params.serial as string
    const channel = (req.params.channel as string | undefined) ?? (req.query.channel as string) ?? '1'

    const cuenta = await getCuentaForSerial(serial)
    if (!cuenta) return res.status(404).json({ error: 'Dispositivo EZCloud no encontrado' })

    const client = new EzcloudClient(cuenta.app_key, cuenta.app_secret, cuenta.base_url)
    const picUrl = await client.captureSnapshot(serial, channel)
    res.json({ url: picUrl })
  } catch (err) { next(err) }
}

// ─── alertas toggle ──────────────────────────────────────────────────────────

export async function setAlertasHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const serial = req.params.serial as string
    const activas = Boolean(req.body?.activas)

    const { prisma } = await import('../../shared/config/prisma')
    const rows: { id: string }[] = await prisma.$queryRaw`
      SELECT id::text FROM dispositivos WHERE ezcloud_serial = ${serial} LIMIT 1
    `
    if (!rows[0]) return res.status(404).json({ error: 'Dispositivo no encontrado' })

    await repo.setAlertaActiva(rows[0].id, activas)
    res.json({ ok: true, serial, alertas_activas: activas })
  } catch (err) { next(err) }
}

// ─── proteccion-clientes (panel) ─────────────────────────────────────────────

export async function getProteccionClientesHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const comunidadId = req.query.comunidad_id as string
    if (!comunidadId) return res.status(400).json({ error: 'comunidad_id requerido' })
    res.json(await repo.getProteccionClientes(comunidadId))
  } catch (err) { next(err) }
}

export async function setProteccionClienteHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const { cliente_id, comunidad_id, activa } = req.body
    if (!cliente_id || !comunidad_id || typeof activa !== 'boolean')
      return res.status(400).json({ error: 'cliente_id, comunidad_id y activa (boolean) son requeridos' })
    await repo.setProteccionCliente(String(cliente_id), String(comunidad_id), Boolean(activa))
    res.json({ ok: true })
  } catch (err) { next(err) }
}

// ─── mi-proteccion (wa-bot — cliente controla su propia suscripción) ─────────

export async function getMiProteccionHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const celular  = req.query.celular  as string
    const comunidad = req.query.comunidad as string
    if (!celular || !comunidad) return res.status(400).json({ error: 'celular y comunidad requeridos' })
    const tieneProteccion = await repo.comunidadTieneEzcloud(comunidad)
    const activa = tieneProteccion
      ? await repo.getProteccionClientePorCelular(celular, comunidad)
      : false
    res.json({ tieneProteccion, activa })
  } catch (err) { next(err) }
}

export async function setMiProteccionHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const { celular, comunidad, activa } = req.body
    if (!celular || !comunidad || typeof activa !== 'boolean')
      return res.status(400).json({ error: 'celular, comunidad y activa (boolean) requeridos' })
    await repo.setProteccionClientePorCelular(String(celular), String(comunidad), Boolean(activa))
    res.json({ ok: true, activa })
  } catch (err) { next(err) }
}

// ─── proteccion (internal — wa-bot) ──────────────────────────────────────────

export async function proteccionStatusHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const comunidad = (req.query.comunidad ?? req.body?.comunidad) as string | undefined
    if (!comunidad) return res.status(400).json({ error: 'comunidad requerido' })
    const estado = await repo.getEstadoAlertasComunidad(comunidad)
    res.json(estado)
  } catch (err) { next(err) }
}

export async function proteccionToggleHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const comunidad = (req.query.comunidad ?? req.body?.comunidad) as string | undefined
    const activas   = Boolean(req.body?.activas)
    if (!comunidad) return res.status(400).json({ error: 'comunidad requerido' })
    const count = await repo.setAlertasComunidad(comunidad, activas)
    res.json({ ok: true, activas, camaras_actualizadas: count })
  } catch (err) { next(err) }
}

// ─── alarm webhook (POST /alarm-webhook — called by EZCloud/Uniview cloud) ────

export async function alarmWebhookHandler(req: Request, res: Response) {
  // Respond immediately so EZCloud doesn't time out and retry
  res.status(200).json({ ok: true })

  try {
    const body = req.body ?? {}

    // Normalize EZCloud webhook payload → EzAlarm
    // EZCloud may use different field name casing depending on firmware version
    // Accept both EZCloud cloud format (deviceSerial) and Uniview ISAPI camera-push format (deviceID)
    const serial = String(
      body.deviceSerial ?? body.DeviceSerial ?? body.device_serial ??
      body.deviceID     ?? body.DeviceID     ?? body.device_id     ??
      body.serial ?? ''
    ).trim()

    if (!serial) {
      console.log('[ezcloud-webhook] Payload sin deviceSerial/deviceID — ignorado:', JSON.stringify(body))
      return
    }

    const alarmId = String(
      body.alarmId ?? body.AlarmId ?? body.alarm_id ?? body.messageId ?? `wh-${Date.now()}`
    )

    // Dedup (shared set with the poller)
    if (processedAlarms.has(alarmId)) {
      console.log(`[ezcloud-webhook] Alarma ${alarmId} ya procesada — ignorada`)
      return
    }
    processedAlarms.add(alarmId)
    if (processedAlarms.size > 1000) {
      const first = processedAlarms.values().next().value
      if (first) processedAlarms.delete(first)
    }

    // Map Uniview ISAPI string eventType → numeric alarmType
    // EZCloud numeric: 1=motion, 2=person, 3=vehicle
    // Uniview ISAPI strings: "VMD"=motion, "humanDetection"=person, "vehicleDetection"=vehicle
    const rawType = body.alarmType ?? body.AlarmType ?? body.alarm_type ?? body.eventType ?? body.EventType
    let alarmType = 1
    if (typeof rawType === 'string') {
      const t = rawType.toLowerCase()
      if (t.includes('human') || t.includes('person'))   alarmType = 2
      else if (t.includes('vehicle') || t.includes('car')) alarmType = 3
      else alarmType = 1 // motion / VMD / default
    } else {
      alarmType = Number(rawType ?? 1)
    }

    // Extract inline base64 snapshot (Uniview ISAPI camera-level push)
    // Camera sends: { picture: "<base64>", pictureBuffer: "<base64>", snap: "<base64>" }
    const rawPic = body.picture ?? body.Picture ?? body.pictureBuffer ?? body.PictureBuffer ??
                   body.snap   ?? body.Snap    ?? body.image          ?? body.Image
    const picBase64 = rawPic ? String(rawPic) : undefined

    const alarm: EzAlarm = {
      alarmId,
      deviceSerial: serial,
      channelNo:    Number(body.channelNo ?? body.ChannelNo ?? body.channel_no ?? body.channelID ?? 1),
      alarmType,
      alarmTime:    Number(body.alarmTime ?? body.AlarmTime ?? body.alarm_time ?? Math.floor(Date.now() / 1000)),
      picUrl:       (body.picUrl ?? body.PicUrl ?? body.pic_url ?? body.imageUrl ?? undefined) as string | undefined,
      picBase64,
    }

    console.log(`[ezcloud-webhook] serial=${serial} tipo=${alarm.alarmType} id=${alarmId} hasPic=${!!picBase64 || !!alarm.picUrl}`)

    const cuenta = await getCuentaForSerial(serial)
    if (!cuenta) {
      console.log(`[ezcloud-webhook] Sin cuenta EZCloud para serial=${serial}`)
      return
    }

    const client = new EzcloudClient(cuenta.app_key, cuenta.app_secret, cuenta.base_url)
    await handleAlarm(alarm, client)

  } catch (err: any) {
    console.error('[ezcloud-webhook] Error procesando alarma:', err.message)
  }
}

// ─── clip upload (camera pushes video via HTTP multipart when alarm fires) ────
//
// Camera configuration (Uniarch/Uniview web UI):
//   Event → Basic Event → Motion Detection → Linkage Method → Upload to FTP/HTTP
//   URL: https://api.whatseg.com/api/ext/ezcloud/clip-upload
//   Method: POST  |  File field: file  |  Serial header: X-Device-Serial
//
// The camera posts multipart/form-data with the recording (AVI or MP4).
// We convert to MP4 with ffmpeg (WhatsApp-compatible H.264 baseline) and send via wa-bridge.

export async function clipUploadHandler(req: Request, res: Response): Promise<void> {
  // Respond immediately so the camera doesn't time out
  res.status(200).json({ ok: true })

  let rawFilePath: string | null = null
  let mp4FilePath: string | null = null

  try {
    // Extract serial from headers, query, or filename
    const serial = (
      req.headers['x-device-serial'] ??
      req.headers['x-serial'] ??
      req.query.serial ??
      req.query.deviceSerial ??
      ''
    ) as string

    // Read raw body or multipart manually.
    // Express is configured with express.raw() or express.json() upstream.
    // For multipart we read the raw buffer that Express preserves in req.body
    // (busboy/multer not required — we write the raw body and split it).
    // Simpler: use the file if a multipart parser has already put it in req.file,
    // otherwise save the raw body as-is.
    const contentType = (req.headers['content-type'] || '').toLowerCase()
    const id = randomUUID()

    if ((req as any).file) {
      // multer/similar already parsed it
      rawFilePath = (req as any).file.path
    } else {
      // Save raw body as-is (works for both octet-stream and multipart)
      const ext = contentType.includes('mp4') ? 'mp4' : 'avi'
      rawFilePath = path.join(os.tmpdir(), `ezclip_raw_${id}.${ext}`)
      const rawBuf: Buffer = req.body instanceof Buffer ? req.body : Buffer.from(req.body || '')
      if (!rawBuf.length) {
        console.log('[ezcloud-clip] Body vacío — ignorado')
        return
      }
      await fs.writeFile(rawFilePath, rawBuf)
    }

    console.log(`[ezcloud-clip] Clip recibido serial="${serial}" file=${rawFilePath}`)

    // Convert to WhatsApp-compatible MP4 (H.264 baseline, AAC, ≤30 fps, width divisible by 2)
    mp4FilePath = path.join(os.tmpdir(), `ezclip_${id}.mp4`)
    try {
      await execAsync(
        `ffmpeg -y -i "${rawFilePath}" -c:v libx264 -profile:v baseline -level 3.0 ` +
        `-vf "scale=trunc(iw/2)*2:trunc(ih/2)*2" -r 15 -c:a aac -b:a 64k -movflags +faststart ` +
        `"${mp4FilePath}"`,
        { timeout: 60_000 }
      )
    } catch (e: any) {
      // If ffmpeg fails, try sending the raw file directly
      console.warn('[ezcloud-clip] ffmpeg falló, intentando enviar archivo original:', e.message)
      mp4FilePath = rawFilePath
      rawFilePath = null   // prevent double-delete
    }

    // Find device by serial (if provided) or skip community lookup
    const { prisma } = await import('../../shared/config/prisma')
    let comunidadId: string | null = null
    if (serial) {
      const rows: { comunidad_id: string | null }[] = await prisma.$queryRaw`
        SELECT comunidad_id::text FROM dispositivos WHERE ezcloud_serial = ${serial} LIMIT 1
      `
      comunidadId = rows[0]?.comunidad_id ?? null
    }

    // Get phones
    let phones: string[] = []
    if (comunidadId) {
      phones = await repo.getClientesWhatsapp(comunidadId)
    }

    if (phones.length === 0) {
      console.log(`[ezcloud-clip] Sin destinatarios para serial="${serial}" — guardado en ${mp4FilePath}`)
      return
    }

    // Build caption
    const hora = new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Bogota' })
    const caption = `📹 *Clip de seguridad*\nMovimiento detectado\nCámara: ${serial || 'desconocida'}\nHora: ${hora}`

    // Send via wa-bridge
    const bridgeUrl = `http://127.0.0.1:${process.env.WA_BRIDGE_PORT ?? '3072'}/send-media`
    const normalizePhone = (p: string): string | null => {
      const d = p.replace(/\D/g, '')
      if (d.length === 10)                            return `57${d}`
      if (d.length === 12 && d.startsWith('57'))      return d
      if (d.length > 7)                               return d
      return null
    }

    for (const phone of phones) {
      const num = normalizePhone(phone)
      if (!num) continue
      await fetch(bridgeUrl, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ phone: num, filePath: mp4FilePath, mimeType: 'video/mp4', caption }),
        signal:  AbortSignal.timeout(30_000),
      }).catch(e => console.error('[ezcloud-clip] wa-bridge error:', e.message))
    }

    console.log(`[ezcloud-clip] Clip serial="${serial}" → ${phones.length} destinatarios`)

  } catch (err: any) {
    console.error('[ezcloud-clip] Error:', err.message)
  } finally {
    // Clean up temp files
    if (rawFilePath) await fs.unlink(rawFilePath).catch(() => {})
    if (mp4FilePath && mp4FilePath !== rawFilePath) await fs.unlink(mp4FilePath).catch(() => {})
  }
}

// ─── helper ───────────────────────────────────────────────────────────────────

async function getCuentaForSerial(serial: string): Promise<repo.CuentaEzcloud | null> {
  const { prisma } = await import('../../shared/config/prisma')
  const rows: { cuenta_ezcloud_id: string }[] = await prisma.$queryRaw`
    SELECT cuenta_ezcloud_id::text
    FROM dispositivos
    WHERE ezcloud_serial = ${serial}
    LIMIT 1
  `
  if (!rows[0]?.cuenta_ezcloud_id) return null
  return repo.getCuentaById(rows[0].cuenta_ezcloud_id)
}
