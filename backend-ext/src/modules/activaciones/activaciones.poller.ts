import { prisma } from '../../shared/config/prisma'
import { enviarViaEvo } from '../domotica-wa/domotica-wa.controller'

const POLL_INTERVAL_MS = 20_000

// Arrancamos desde "ahora" para no reenviar activaciones históricas
let lastCheckedAt = new Date()

type ActivacionRow = {
  id: string
  comunidad_id: string
  comunidad_nombre: string
  cliente_nombre: string | null
  cliente_identificador: string | null
  tipo_emergencia: string | null
  created_at: Date
}

function formatEmergencia(tipo: string | null): string {
  switch (tipo) {
    case 'POLICIA':          return '🚓 Policía'
    case 'BOMBEROS':         return '🚒 Bomberos'
    case 'ASISTENCIA_MEDICA': return '🚑 Médicos'
    default:                 return '🚨 Alarma'
  }
}

async function notificarJefes(): Promise<void> {
  const desde = lastCheckedAt
  lastCheckedAt = new Date()

  const activaciones = await prisma.$queryRawUnsafe<ActivacionRow[]>(
    `SELECT a.id, a.comunidad_id, a.tipo_emergencia, a.created_at,
            com.nombre     AS comunidad_nombre,
            c.nombre       AS cliente_nombre,
            c.identificador AS cliente_identificador
     FROM activaciones a
     JOIN comunidades com ON com.id = a.comunidad_id
     LEFT JOIN clientes c ON c.id = a.cliente_id
     JOIN dispositivos d ON d.id = a.dispositivo_id AND d.tipo = 'ALARMA'
     WHERE a.created_at > $1
       AND a.resultado = 'EXITOSO'
     ORDER BY a.created_at ASC`,
    desde
  )

  if (activaciones.length === 0) return

  for (const act of activaciones) {
    const jefes = await prisma.$queryRawUnsafe<{ celular: string }[]>(
      `SELECT j.celular
       FROM jefes j
       JOIN jefes_comunidades jc ON jc.jefe_id = j.id
       WHERE jc.comunidad_id = $1
         AND j.activo = true`,
      act.comunidad_id
    )

    if (jefes.length === 0) continue

    const emergencia = formatEmergencia(act.tipo_emergencia)
    const id = act.cliente_identificador ? ` (${act.cliente_identificador})` : ''
    const residente  = act.cliente_nombre ? `Residente: ${act.cliente_nombre}${id}\n` : ''
    const hora = new Date(act.created_at).toLocaleTimeString('es-CO', {
      hour: '2-digit', minute: '2-digit', timeZone: 'America/Bogota',
    })

    const texto =
      `🚨 *Alarma activada*\n` +
      `${emergencia}\n` +
      `${residente}` +
      `Comunidad: ${act.comunidad_nombre}\n` +
      `Hora: ${hora}`

    for (const jefe of jefes) {
      const phone = jefe.celular.replace(/\D/g, '')
      if (!phone) continue
      await enviarViaEvo(phone, texto)
        .catch(e => console.error('[activaciones-poller] wa error:', e.message))
    }

    console.log(`[activaciones-poller] Activación ${act.id} → ${jefes.length} jefe(s) notificados`)
  }
}

export function startActivacionesPoller(): void {
  setInterval(() => {
    notificarJefes().catch(e =>
      console.error('[activaciones-poller] Error:', e.message)
    )
  }, POLL_INTERVAL_MS)
  console.log('[activaciones-poller] Iniciado — intervalo 20 s')
}
