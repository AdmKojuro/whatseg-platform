import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

export async function listarConversaciones(): Promise<unknown[]> {
  return prisma.$queryRaw`
    SELECT * FROM (
      SELECT DISTINCT ON (celular)
        celular,
        nombre,
        texto          AS ultimo_mensaje,
        direccion      AS ultima_direccion,
        created_at     AS ultima_fecha,
        (SELECT COUNT(*)::int FROM domotica_wa_mensajes m2 WHERE m2.celular = m1.celular) AS total_mensajes
      FROM domotica_wa_mensajes m1
      ORDER BY celular, created_at DESC
    ) sub
    ORDER BY ultima_fecha DESC
  `
}

export async function listarMensajes(celular: string, limit = 200): Promise<unknown[]> {
  return prisma.$queryRaw`
    SELECT id, celular, nombre, direccion, texto, media_url, created_at
    FROM domotica_wa_mensajes
    WHERE celular = ${celular}
    ORDER BY created_at ASC
    LIMIT ${limit}
  `
}

export async function guardarMensaje(
  celular: string,
  nombre: string,
  direccion: 'IN' | 'OUT',
  texto: string,
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO domotica_wa_mensajes (celular, nombre, direccion, texto)
    VALUES (${celular}, ${nombre}, ${direccion}, ${texto})
  `
}

/** Resuelve un LID a teléfono desde la tabla lid_registros (creada por el antiguo bot Baileys) */
export async function getLidPhone(lid: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ telefono: string }[]>`
    SELECT telefono FROM lid_registros WHERE lid = ${lid} LIMIT 1
  `
  return rows[0]?.telefono ?? null
}

/** Guarda o actualiza el mapeo LID → teléfono en lid_registros */
export async function saveLidPhone(lid: string, telefono: string, nombre?: string): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO lid_registros (lid, telefono, nombre)
    VALUES (${lid}, ${telefono}, ${nombre ?? null})
    ON CONFLICT (lid) DO UPDATE SET telefono = ${telefono}, nombre = COALESCE(${nombre ?? null}, lid_registros.nombre)
  `
}

/** Devuelve true si no hay mensajes previos de este número */
export async function esPrimerMensaje(celular: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ c: bigint }[]>`
    SELECT COUNT(*)::bigint AS c FROM domotica_wa_mensajes WHERE celular = ${celular}
  `
  return Number(rows[0]?.c ?? 0) === 0
}

// ── Consultas para el bot de acceso ──────────────────────────────────────────

export async function buscarClientePorCelular(celular: string): Promise<{ id: string; nombre: string; celular: string } | null> {
  // Normalize both sides: strip leading + from input AND from DB column
  // so "+573013906060", "573013906060", "3013906060" all resolve correctly
  const c = celular.replace(/^\+/, '')
  const rows = await prisma.$queryRaw<{ id: string; nombre: string; celular: string }[]>`
    SELECT id::text AS id, nombre, celular
    FROM clientes WHERE regexp_replace(celular, '^\+', '') = ${c} LIMIT 1
  `
  return rows[0] ?? null
}

export async function listarComunidadesCliente(clienteId: string): Promise<{ id: string; nombre: string; codigo: string }[]> {
  return prisma.$queryRaw<{ id: string; nombre: string; codigo: string }[]>`
    SELECT c.id::text AS id, c.nombre, c.codigo
    FROM comunidades c
    JOIN clientes_comunidades cc ON cc.comunidad_id::text = c.id::text
    WHERE cc.cliente_id::text = ${clienteId}
    ORDER BY c.nombre
  `
}

export async function listarDispositivosComunidad(comunidadId: string): Promise<{ id: string; nombre: string; tipo: string; mqtt_device_id: string | null; mqtt_kind: string | null; online: boolean }[]> {
  return prisma.$queryRaw<{ id: string; nombre: string; tipo: string; mqtt_device_id: string | null; mqtt_kind: string | null; online: boolean }[]>`
    SELECT id::text AS id, nombre, tipo, mqtt_device_id, mqtt_kind, online
    FROM dispositivos
    WHERE comunidad_id::text = ${comunidadId}
      AND configurado = true
    ORDER BY tipo DESC, nombre ASC
  `
}

export async function registrarActivacion(
  dispositivoId: string,
  comunidadId: string,
  clienteId: string,
  resultado: 'EXITOSO' | 'FALLIDO' | 'DISPOSITIVO_OFFLINE',
  detalle?: string,
  tipoEmergencia?: 'POLICIA' | 'BOMBEROS' | 'ASISTENCIA_MEDICA',
): Promise<void> {
  if (tipoEmergencia) {
    await prisma.$executeRaw`
      INSERT INTO activaciones (id, dispositivo_id, comunidad_id, cliente_id, resultado, detalle, tipo_emergencia)
      VALUES (
        gen_random_uuid()::text,
        ${dispositivoId}, ${comunidadId}, ${clienteId},
        ${resultado}::"ResultadoActivacion",
        ${detalle ?? null},
        ${tipoEmergencia}::"TipoEmergencia"
      )
    `
  } else {
    await prisma.$executeRaw`
      INSERT INTO activaciones (id, dispositivo_id, comunidad_id, cliente_id, resultado, detalle)
      VALUES (
        gen_random_uuid()::text,
        ${dispositivoId}, ${comunidadId}, ${clienteId},
        ${resultado}::"ResultadoActivacion",
        ${detalle ?? null}
      )
    `
  }
}

/**
 * Devuelve true si el bot no ha respondido a este número en los últimos N minutos.
 * Evita que el bot inunde con respuestas automáticas en conversaciones activas.
 */
export async function sinRespuestaReciente(celular: string, minutos = 5): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ c: bigint }[]>`
    SELECT COUNT(*)::bigint AS c
    FROM domotica_wa_mensajes
    WHERE celular    = ${celular}
      AND direccion  = 'OUT'
      AND created_at > NOW() - (${minutos} * INTERVAL '1 minute')
  `
  return Number(rows[0]?.c ?? 0) === 0
}
