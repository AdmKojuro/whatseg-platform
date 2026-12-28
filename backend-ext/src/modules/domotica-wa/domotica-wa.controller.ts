import type { Request, Response, NextFunction } from 'express'
import * as repo from './domotica-wa.repository'
import { procesarMensajeBot } from './domotica-wa.bot'

const EVO_URL  = process.env.EVO_API_URL   || 'http://localhost:8080'
const EVO_KEY  = process.env.EVO_API_KEY   || 'evo-whatseg-2024-secret'
const EVO_INST = process.env.EVO_INSTANCE  || 'whatseg-bot'

async function evoFetch(path: string, options: RequestInit = {}) {
  return fetch(`${EVO_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'apikey': EVO_KEY,
      ...(options.headers as Record<string, string> ?? {}),
    },
    signal: AbortSignal.timeout(10_000),
  })
}

export async function enviarViaEvo(phone: string, texto: string) {
  // JIDs (@s.whatsapp.net, @lid) are passed as-is; plain phones strip non-digits
  const number = phone.includes('@') ? phone : phone.replace(/\D/g, '')
  const r = await evoFetch(`/message/sendText/${EVO_INST}`, {
    method: 'POST',
    body: JSON.stringify({ number, text: texto }),
  })
  if (!r.ok) throw new Error(`Evolution API ${r.status}: ${await r.text()}`)
}

// ── Estado de la conexión ─────────────────────────────────────────────────────

export async function waStatus(req: Request, res: Response, next: NextFunction) {
  try {
    const r = await evoFetch('/instance/fetchInstances')
    if (!r.ok) throw new Error(`Evolution API ${r.status}`)
    const instances = await r.json() as any[]
    const inst = Array.isArray(instances)
      ? instances.find(i => i.name === EVO_INST)
      : null
    if (!inst) return res.json({ status: 'disconnected', qrDataUrl: null, phone: null })
    const connected = inst.connectionStatus === 'open'
    const phone = inst.ownerJid?.replace('@s.whatsapp.net', '') ?? null
    res.json({ status: connected ? 'connected' : 'disconnected', qrDataUrl: null, phone })
  } catch (err: any) {
    res.json({ status: 'disconnected', qrDataUrl: null, phone: null, error: err?.message })
  }
}

export async function waLogout(req: Request, res: Response, next: NextFunction) {
  try {
    const r = await evoFetch(`/instance/logout/${EVO_INST}`, { method: 'DELETE' })
    const data = await r.json().catch(() => ({}))
    res.json(data)
  } catch (err: any) {
    res.status(502).json({ ok: false, error: err?.message })
  }
}

// ── Conversaciones y mensajes ─────────────────────────────────────────────────

export async function listarConversaciones(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await repo.listarConversaciones())
  } catch (err) { next(err) }
}

export async function listarMensajes(req: Request, res: Response, next: NextFunction) {
  try {
    const celular = String(req.params.celular)
    res.json(await repo.listarMensajes(celular))
  } catch (err) { next(err) }
}

// ── Enviar mensaje desde el panel ─────────────────────────────────────────────

export async function enviarMensaje(req: Request, res: Response, next: NextFunction) {
  try {
    const celular = String(req.params.celular)
    const { texto } = req.body as { texto: string }
    if (!texto?.trim()) return res.status(400).json({ error: 'texto requerido' })

    await enviarViaEvo(celular, texto)
    await repo.guardarMensaje(celular, 'Agente', 'OUT', texto)
    res.json({ ok: true })
  } catch (err) { next(err) }
}

// ── Webhook de Evolution API (sin auth — lo llama Evolution API) ──────────────

export async function evoWebhook(req: Request, res: Response) {
  // Siempre responder 200 para que Evolution API no reintente
  res.json({ ok: true })

  try {
    const body  = req.body
    const event = body?.event as string
    const data  = body?.data

    console.log(`[domotica-wa] webhook event="${event}" dataType=${Array.isArray(data) ? 'array' : typeof data}`)

    if (event === 'messages.upsert') {
      // Evolution API v2 puede enviar data como array o como objeto
      const msgs: any[] = Array.isArray(data) ? data : [data]
      for (const msg of msgs) {
        await procesarMensajeEntrante(msg)
      }
    }
  } catch (err: any) {
    console.error('[domotica-wa] webhook error:', err?.message)
  }
}

async function procesarMensajeEntrante(data: any) {
  if (!data) return
  const key = data.key || {}
  if (key.fromMe) return                                // ignorar mensajes propios
  const jid = key.remoteJid || ''
  console.log(`[domotica-wa] procesando jid=${jid} fromMe=${key.fromMe}`)

  let phone: string
  const nombre = data.pushName || jid

  if (jid.endsWith('@s.whatsapp.net')) {
    // Normalizar con + para consistencia con datos existentes
    const digits = jid.replace('@s.whatsapp.net', '').replace(/\D/g, '')
    phone = `+${digits}`
  } else if (jid.endsWith('@lid')) {
    // Resolver LID → teléfono real desde lid_registros
    const lid = jid.replace('@lid', '')
    const mapped = await repo.getLidPhone(lid)
    if (mapped) {
      // Usar el teléfono tal cual está en lid_registros (ya tiene +)
      phone = mapped.startsWith('+') ? mapped : `+${mapped.replace(/\D/g, '')}`
      console.log(`[domotica-wa] LID ${lid} → ${phone}`)
    } else {
      // LID desconocido — usar JID completo como clave de sesión
      phone = `${lid}@lid`
      console.log(`[domotica-wa] LID ${lid} sin mapeo — solicitando número al usuario`)
    }
  } else {
    return  // ignorar grupos y otros
  }

  // Extraer texto según tipo de mensaje
  const msg = data.message || {}
  const texto =
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    (msg.audioMessage    ? '[Audio recibido]'     : '') ||
    (msg.imageMessage    ? '[Imagen recibida]'    : '') ||
    (msg.videoMessage    ? '[Video recibido]'     : '') ||
    (msg.documentMessage ? '[Documento recibido]' : '') ||
    (msg.stickerMessage  ? '[Sticker recibido]'   : '') ||
    ''

  if (!texto) return

  // Guardar mensaje entrante
  await repo.guardarMensaje(phone, nombre, 'IN', texto)
  console.log(`[domotica-wa] IN ${phone} (${nombre}): "${texto.slice(0, 60)}"`)

  // Procesar con el bot de acceso
  const respuesta = await procesarMensajeBot(phone, nombre, texto)
  if (respuesta) {
    await enviarViaEvo(phone, respuesta).catch(() => {})
    await repo.guardarMensaje(phone, 'Bot', 'OUT', respuesta).catch(() => {})
    console.log(`[domotica-wa] OUT ${phone}: "${respuesta.slice(0, 80)}"`)
  }
}
