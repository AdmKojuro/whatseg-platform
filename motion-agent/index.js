/**
 * motion-agent — Agente local de detección de movimiento EZCloud
 *
 * Corre en cualquier PC/Raspberry Pi en la red local de las cámaras.
 * Captura frames RTSP con ffmpeg, detecta movimiento por diferencia de
 * píxeles y envía snapshot + alerta al webhook del VPS.
 *
 * Requisitos: Node.js 18+ y ffmpeg disponible en PATH
 */

'use strict'

const { exec }     = require('child_process')
const { promisify } = require('util')
const fs           = require('fs/promises')
const os           = require('os')
const path         = require('path')
const crypto       = require('crypto')
const cfg          = require('./config')

const execAsync = promisify(exec)

const SNAP_W = 64
const SNAP_H = 64

// ─── state ─────────────────────────────────────────────────────────────────

const prevPixels = new Map()   // serial → Buffer 4096 bytes (64×64 gris)
const pending    = new Map()   // serial → frames consecutivos con movimiento
const cooldown   = new Map()   // serial → timestamp de último alerta
let   busy       = false

// ─── ffmpeg helpers ────────────────────────────────────────────────────────

/** Captura 1 frame del stream RTSP y lo escala a 64×64 gris → Buffer raw */
async function captureGrayFrame(rtspUrl) {
  const id  = crypto.randomUUID()
  const out = path.join(os.tmpdir(), `ma_${id}.raw`)

  // Intenta TCP primero, luego UDP si falla (algunos routers bloquean TCP RTSP)
  const transports = ['tcp', 'udp']
  for (const transport of transports) {
    try {
      await execAsync(
        `ffmpeg -y -loglevel warning -rtsp_transport ${transport}` +
        ` -timeout 5000000 -i "${rtspUrl}"` +
        ` -vf "scale=${SNAP_W}:${SNAP_H},format=gray8" -f rawvideo -frames:v 1 "${out}"`,
        { timeout: 8_000 }
      )
      const buf = await fs.readFile(out)
      if (buf.length === SNAP_W * SNAP_H) return buf
    } catch (e) {
      const stderr = (e.stderr || '').trim()
      const lines  = stderr.split('\n').filter(l => l.trim())
      const relevant = lines.slice(-4).join(' | ')
      if (relevant) {
        console.log(`\n  [ffmpeg/${transport}] ${relevant}`)
      } else if (transport === transports[transports.length - 1]) {
        // Solo mostrar "timeout" en el último intento
        console.log(`\n  [ffmpeg] Sin respuesta en ${rtspUrl.replace(/:[^:@]+@/, ':***@')}`)
      }
    }
  }
  fs.unlink(out).catch(() => {})
  return null
}

/** Captura un JPEG de buena calidad para enviar por WhatsApp */
async function captureSnapshot(rtspUrl) {
  const id  = crypto.randomUUID()
  const out = path.join(os.tmpdir(), `ma_snap_${id}.jpg`)
  try {
    await execAsync(
      `ffmpeg -y -loglevel quiet -rtsp_transport tcp -i "${rtspUrl}" ` +
      `-vf "scale=${cfg.snapshotWidth}:${cfg.snapshotHeight}" -frames:v 1 -q:v 3 "${out}"`,
      { timeout: 15_000 }
    )
    const buf = await fs.readFile(out)
    return buf.length > 1000 ? buf : null   // descartar si el archivo es sospechosamente pequeño
  } catch { return null }
  finally { fs.unlink(out).catch(() => {}) }
}

// ─── motion diff ───────────────────────────────────────────────────────────

function avgPixelDiff(a, b) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i])
  return sum / a.length
}

// ─── alert ─────────────────────────────────────────────────────────────────

async function sendAlert(cam) {
  const jpegBuf = await captureSnapshot(cam.rtspUrl)

  const hora = new Date().toLocaleTimeString('es-CO',
    { hour: '2-digit', minute: '2-digit', timeZone: 'America/Bogota' })

  const body = {
    deviceSerial: cam.serial,
    alarmType:    1,                                    // 1 = movimiento
    alarmTime:    Math.floor(Date.now() / 1000),
  }

  if (jpegBuf) {
    // El webhook acepta base64 en campo "picture"
    body.picture = jpegBuf.toString('base64')
  }

  try {
    const res = await fetch(cfg.webhookUrl, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
      signal:  AbortSignal.timeout(20_000),
    })
    const icon = res.ok ? '✅' : '⚠️'
    console.log(`${icon} [${hora}] Alerta enviada ${cam.label} (${cam.serial.slice(-6)}) → HTTP ${res.status}${jpegBuf ? ' + foto' : ''}`)
  } catch (e) {
    console.error(`❌ [${hora}] Error enviando alerta ${cam.serial.slice(-6)}:`, e.message)
  }
}

// ─── poll loop ─────────────────────────────────────────────────────────────

async function poll() {
  if (busy) return
  busy = true
  try {
    for (const cam of cfg.cameras) {
      try {
        const pixels = await captureGrayFrame(cam.rtspUrl)
        if (!pixels) {
          process.stdout.write(`\r⚠️  ${cam.label}: no se pudo capturar frame    `)
          continue
        }

        const prev = prevPixels.get(cam.serial)
        prevPixels.set(cam.serial, pixels)

        if (!prev) {
          process.stdout.write(`\r📷 ${cam.label}: primer frame OK    `)
          continue
        }

        const score = avgPixelDiff(prev, pixels)
        process.stdout.write(`\r📷 ${cam.label}: Δ=${score.toFixed(1).padStart(5)}   `)

        if (score > cfg.motionThreshold) {
          const n = (pending.get(cam.serial) ?? 0) + 1
          pending.set(cam.serial, n)

          const lastAlert = cooldown.get(cam.serial) ?? 0
          if (n >= cfg.motionConfirm && Date.now() - lastAlert > cfg.cooldownMs) {
            console.log(`\n🚨 MOVIMIENTO ${cam.label} (${cam.serial.slice(-6)}) Δ=${score.toFixed(1)}`)
            cooldown.set(cam.serial, Date.now())
            pending.set(cam.serial, 0)
            sendAlert(cam).catch(e => console.error('[sendAlert]', e.message))
          }
        } else {
          pending.set(cam.serial, 0)
        }
      } catch (e) {
        console.error(`\n[${cam.serial.slice(-6)}] Error en poll:`, e.message)
      }
    }
  } finally {
    busy = false
  }
}

// ─── main ──────────────────────────────────────────────────────────────────

console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
console.log(' motion-agent — WhatsEg EZCloud')
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
cfg.cameras.forEach(c =>
  console.log(` 📷 ${c.label.padEnd(20)} ${c.rtspUrl.replace(/:[^:@]+@/, ':***@')}`)
)
console.log(` 🔗 Webhook: ${cfg.webhookUrl}`)
console.log(` ⚙️  Umbral: Δ>${cfg.motionThreshold} | Confirmar: ${cfg.motionConfirm} frames | Cooldown: ${cfg.cooldownMs/1000}s`)
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n')

// ─── probe RTSP URLs to auto-detect working IP ─────────────────────────────

async function probeRtsp(rtspUrl) {
  const id  = crypto.randomUUID()
  const out = path.join(os.tmpdir(), `ma_probe_${id}.raw`)
  try {
    await execAsync(
      `ffmpeg -y -loglevel error -rtsp_transport tcp -timeout 3000000 -i "${rtspUrl}"` +
      ` -vf "scale=8:8,format=gray8" -f rawvideo -frames:v 1 "${out}"`,
      { timeout: 5_000 }
    )
    const buf = await fs.readFile(out).catch(() => null)
    return buf && buf.length > 0
  } catch { return false }
  finally { fs.unlink(out).catch(() => {}) }
}

// Verificar ffmpeg disponible
execAsync('ffmpeg -version').then(async () => {
  console.log('✅ ffmpeg encontrado\n')

  // Auto-probe: si hay rtspUrlAlt, intentar ambas y usar la que responde
  for (const cam of cfg.cameras) {
    if (!cam.rtspUrlAlt) continue
    process.stdout.write(`  Probando ${cam.rtspUrl.replace(/:[^:@]+@/, ':***@')} ... `)
    const ok1 = await probeRtsp(cam.rtspUrl)
    if (ok1) { console.log('✅'); continue }
    console.log('❌')
    process.stdout.write(`  Probando ${cam.rtspUrlAlt.replace(/:[^:@]+@/, ':***@')} ... `)
    const ok2 = await probeRtsp(cam.rtspUrlAlt)
    if (ok2) {
      console.log('✅ → usando URL alternativa')
      cam.rtspUrl = cam.rtspUrlAlt
    } else {
      console.log('❌')
      console.log(`  ⚠️  Ninguna URL responde para ${cam.label}`)
      console.log(`     Verifica la IP con: ping 192.168.1.13 y ping 192.168.1.51`)
    }
  }
  console.log()

  // Warm-up: esperar 1 s antes del primer poll
  setTimeout(() => {
    poll()
    setInterval(poll, cfg.snapIntervalMs)
  }, 1_000)
}).catch(() => {
  console.error('❌ ERROR: ffmpeg no encontrado en PATH')
  console.error('   Descarga: https://ffmpeg.org/download.html')
  console.error('   Asegúrate de que ffmpeg.exe esté en PATH antes de correr este script.')
  process.exit(1)
})

process.on('SIGINT', () => {
  console.log('\nDeteniendo agente...')
  process.exit(0)
})
