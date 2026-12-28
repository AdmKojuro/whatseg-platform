import { publishMqtt } from '../../shared/services/mqtt.service'
import * as repo from './domotica-wa.repository'

// ── Tipos ─────────────────────────────────────────────────────────────────────

interface Cliente    { id: string; nombre: string; celular: string }
interface Comunidad  { id: string; nombre: string; codigo: string }
interface Dispositivo {
  id: string; nombre: string; tipo: string
  mqtt_device_id: string | null; mqtt_kind: string | null; online: boolean
}

type Sesion =
  | { step: 'registro_lid' }
  | { step: 'seleccion_comunidad'; cliente: Cliente; comunidades: Comunidad[] }
  | { step: 'menu';                cliente: Cliente; comunidad: Comunidad; dispositivos: Dispositivo[] }
  | { step: 'seleccion_dispositivo'; cliente: Cliente; comunidad: Comunidad; dispositivos: Dispositivo[] }
  | { step: 'confirmar_dispositivo'; cliente: Cliente; comunidad: Comunidad; dispositivo: Dispositivo }
  | { step: 'seleccion_alarma';    cliente: Cliente; comunidad: Comunidad; alarmas: Dispositivo[] }

// ── Sesiones en memoria ───────────────────────────────────────────────────────

const sesiones = new Map<string, { sesion: Sesion; ts: number }>()
const SESSION_TTL = 10 * 60 * 1000

function getSesion(phone: string): Sesion | null {
  const e = sesiones.get(phone)
  if (!e) return null
  if (Date.now() - e.ts > SESSION_TTL) { sesiones.delete(phone); return null }
  return e.sesion
}

function setSesion(phone: string, sesion: Sesion) {
  sesiones.set(phone, { sesion, ts: Date.now() })
}

function clearSesion(phone: string) { sesiones.delete(phone) }

// ── Helpers ───────────────────────────────────────────────────────────────────

const SALUDOS = ['hola', 'hi', 'hello', 'ola', 'oola', 'hoal', 'menu', 'inicio', 'start', 'comenzar', 'buenas', 'buenos', 'buenas tardes', 'buenas noches', 'buenos dias']

function esSaludo(t: string) { return SALUDOS.includes(t.toLowerCase().trim()) }

function fechaHoraCO(): string {
  const now = new Date()
  const parts = new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now)
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]))
  return `${p.day}/${p.month}/${p.year} – ${p.hour}:${p.minute}`
}

/** Extrae el número sin prefijo +57 para mostrar como 🆔 */
function extractId(phone: string): string {
  const digits = phone.replace(/^\+/, '')
  if (digits.startsWith('57') && digits.length > 10) return digits.slice(2)
  return digits
}

// ── Activar vía MQTT ──────────────────────────────────────────────────────────

async function activarMqtt(d: Dispositivo): Promise<boolean> {
  if (!d.mqtt_device_id) return false
  try {
    await publishMqtt(`whatseg/${d.mqtt_device_id}/cmd`, 'relay_on:30')
    return true
  } catch (e) {
    console.error('[bot-wa] MQTT error:', (e as Error).message)
    return false
  }
}

// ── Punto de entrada ──────────────────────────────────────────────────────────

export async function procesarMensajeBot(phone: string, nombre: string, texto: string): Promise<string | null> {
  const input = texto.trim()

  if (esSaludo(input)) clearSesion(phone)

  const sesion = getSesion(phone)

  // ── Sin sesión: LID desconocido — pedir número ───────────────────────────────
  if (!sesion && phone.endsWith('@lid')) {
    setSesion(phone, { step: 'registro_lid' })
    return [
      '👋 *Hola!* Para identificarte en nuestro sistema,',
      'por favor escribe tu *número de celular*.',
      '',
      'Ejemplo: *3001234567*',
    ].join('\n')
  }

  // ── Registro de LID ───────────────────────────────────────────────────────────
  if (sesion?.step === 'registro_lid') {
    const lid = phone.replace('@lid', '')
    const digits = input.replace(/\D/g, '')
    if (digits.length < 10) {
      return [
        'Por favor escribe un número de celular válido (mínimo 10 dígitos).',
        '',
        'Ejemplo: *3001234567*',
      ].join('\n')
    }
    const celular = digits.length === 10 ? '57' + digits : digits
    const cliente = await repo.buscarClientePorCelular(celular)
    if (!cliente) {
      clearSesion(phone)
      return [
        '⚠️ *Usuario no autorizado*',
        '',
        `El número ${digits} no se encuentra registrado en el sistema de la comunidad.`,
        '',
        'Solicita a la administración el registro de tu número.',
      ].join('\n')
    }
    await repo.saveLidPhone(lid, celular, cliente.nombre)
    console.log(`[bot-wa] LID ${lid} registrado → ${celular} (${cliente.nombre})`)
    const comunidades = await repo.listarComunidadesCliente(cliente.id)
    if (comunidades.length === 0) {
      clearSesion(phone)
      return ['⚠️ *Usuario no autorizado*', '', 'No tienes comunidades asignadas.', '', 'Comunícate con tu administrador.'].join('\n')
    }
    if (comunidades.length === 1) {
      const dispositivos = await repo.listarDispositivosComunidad(comunidades[0].id)
      setSesion(phone, { step: 'menu', cliente, comunidad: comunidades[0], dispositivos })
      return '✅ *Número vinculado correctamente*\n\n' + buildMenu(cliente, comunidades[0], dispositivos, phone)
    }
    setSesion(phone, { step: 'seleccion_comunidad', cliente, comunidades })
    return '✅ *Número vinculado correctamente*\n\n' + buildComunidadesList(comunidades)
  }

  // ── Sin sesión: inicio ────────────────────────────────────────────────────────
  if (!sesion) {
    const cliente = await repo.buscarClientePorCelular(phone)
    if (!cliente) {
      return [
        '⚠️ *Usuario no autorizado*',
        '',
        'Su numero no se encuentra registrado en el sistema de la comunidad.',
        '',
        'Para utilizar las funciones de:',
        '🚨 Activar alarma',
        '🚪 Abrir puerta o porton',
        '',
        'Debe solicitar a la administracion el registro de su numero.',
      ].join('\n')
    }

    const comunidades = await repo.listarComunidadesCliente(cliente.id)
    if (comunidades.length === 0) {
      return [
        '⚠️ *Usuario no autorizado*',
        '',
        'No tienes comunidades asignadas.',
        '',
        'Comunicate con tu administrador.',
      ].join('\n')
    }

    if (comunidades.length === 1) {
      const dispositivos = await repo.listarDispositivosComunidad(comunidades[0].id)
      setSesion(phone, { step: 'menu', cliente, comunidad: comunidades[0], dispositivos })
      return buildMenu(cliente, comunidades[0], dispositivos, phone)
    }

    setSesion(phone, { step: 'seleccion_comunidad', cliente, comunidades })
    return buildComunidadesList(comunidades)
  }

  // ── Selección de comunidad ───────────────────────────────────────────────────
  if (sesion.step === 'seleccion_comunidad') {
    const { cliente, comunidades } = sesion
    const idx = parseInt(input) - 1
    if (isNaN(idx) || idx < 0 || idx >= comunidades.length) {
      return buildComunidadesList(comunidades)
    }
    const comunidad = comunidades[idx]
    const dispositivos = await repo.listarDispositivosComunidad(comunidad.id)
    setSesion(phone, { step: 'menu', cliente, comunidad, dispositivos })
    return buildMenu(cliente, comunidad, dispositivos, phone)
  }

  // ── Menú principal ───────────────────────────────────────────────────────────
  if (sesion.step === 'menu') {
    const { cliente, comunidad, dispositivos } = sesion
    const puertas = dispositivos.filter(d => d.tipo === 'PUERTA')
    const alarmas  = dispositivos.filter(d => d.tipo === 'ALARMA')
    const opciones: string[] = []
    if (puertas.length > 0) opciones.push('puerta')
    if (alarmas.length  > 0) opciones.push('alarma')

    const idx = parseInt(input) - 1
    if (isNaN(idx) || idx < 0 || idx >= opciones.length) {
      return buildMenu(cliente, comunidad, dispositivos, phone)
    }

    if (opciones[idx] === 'puerta') {
      if (dispositivos.length === 1) {
        setSesion(phone, { step: 'confirmar_dispositivo', cliente, comunidad, dispositivo: dispositivos[0] })
        return buildConfirmar()
      }
      setSesion(phone, { step: 'seleccion_dispositivo', cliente, comunidad, dispositivos })
      return buildDispositivosList(dispositivos)
    }

    if (opciones[idx] === 'alarma') {
      setSesion(phone, { step: 'seleccion_alarma', cliente, comunidad, alarmas })
      return buildAlarmSelector()
    }
  }

  // ── Selección de dispositivo ──────────────────────────────────────────────────
  if (sesion.step === 'seleccion_dispositivo') {
    const { cliente, comunidad, dispositivos } = sesion
    const idx = parseInt(input) - 1
    if (isNaN(idx) || idx < 0 || idx >= dispositivos.length) {
      return buildDispositivosList(dispositivos)
    }
    const dispositivo = dispositivos[idx]
    setSesion(phone, { step: 'confirmar_dispositivo', cliente, comunidad, dispositivo })
    return buildConfirmar()
  }

  // ── Confirmación ──────────────────────────────────────────────────────────────
  if (sesion.step === 'confirmar_dispositivo') {
    const { cliente, comunidad, dispositivo } = sesion
    clearSesion(phone)

    if (input !== '1') return 'Operacion cancelada.'

    const fecha = fechaHoraCO()
    const id    = extractId(phone)

    if (!dispositivo.online) {
      await repo.registrarActivacion(dispositivo.id, comunidad.id, cliente.id, 'DISPOSITIVO_OFFLINE', 'WhatsApp bot').catch(() => {})
      return [
        `❌ *Su ${dispositivo.nombre} no pudo activarse*`,
        `Unidad: ${comunidad.nombre}`,
        `Nombre: ${cliente.nombre.toUpperCase()}`,
        `🆔 ${id}`,
        `Hora y fecha: ${fecha}`,
        `${dispositivo.nombre} — 🔴 Offline`,
      ].join('\n')
    }

    const ok = await activarMqtt(dispositivo)
    const resultado = ok ? 'EXITOSO' : 'FALLIDO'
    await repo.registrarActivacion(dispositivo.id, comunidad.id, cliente.id, resultado, 'WhatsApp bot').catch(() => {})

    if (ok) {
      return [
        `🔔 *Su ${dispositivo.nombre} ha sido activado con éxito*`,
        `Unidad: ${comunidad.nombre}`,
        `Nombre: ${cliente.nombre.toUpperCase()}`,
        `🆔 ${id}`,
        `Hora y fecha: ${fecha}`,
      ].join('\n')
    } else {
      return [
        `❌ *Su ${dispositivo.nombre} no pudo activarse*`,
        `Unidad: ${comunidad.nombre}`,
        `Nombre: ${cliente.nombre.toUpperCase()}`,
        `🆔 ${id}`,
        `Hora y fecha: ${fecha}`,
        `${dispositivo.nombre} — 🔴 Offline`,
      ].join('\n')
    }
  }

  // ── Selección de tipo de alarma ───────────────────────────────────────────────
  if (sesion.step === 'seleccion_alarma') {
    const { cliente, comunidad, alarmas } = sesion
    const tipos: Array<{ label: string; enum: 'POLICIA' | 'BOMBEROS' | 'ASISTENCIA_MEDICA' }> = [
      { label: 'Policia',  enum: 'POLICIA'          },
      { label: 'Bomberos', enum: 'BOMBEROS'          },
      { label: 'Medicos',  enum: 'ASISTENCIA_MEDICA' },
    ]
    const idx = parseInt(input) - 1
    if (isNaN(idx) || idx < 0 || idx >= tipos.length) {
      return buildAlarmSelector()
    }
    clearSesion(phone)
    const tipo  = tipos[idx]
    const fecha = fechaHoraCO()
    const id    = extractId(phone)

    const resultLines: string[] = []
    for (const alarma of alarmas) {
      let resultado: 'EXITOSO' | 'FALLIDO' | 'DISPOSITIVO_OFFLINE'
      if (!alarma.online) {
        resultado = 'DISPOSITIVO_OFFLINE'
        resultLines.push(`🔴 ${alarma.nombre} — Offline`)
      } else {
        const ok = await activarMqtt(alarma)
        resultado = ok ? 'EXITOSO' : 'FALLIDO'
        resultLines.push(ok ? `🟢 ${alarma.nombre} — Exitoso` : `🔴 ${alarma.nombre} — Offline`)
      }
      await repo.registrarActivacion(alarma.id, comunidad.id, cliente.id, resultado, `WhatsApp bot - ${tipo.label}`, tipo.enum).catch(() => {})
    }

    const todoOffline = resultLines.every(r => r.includes('Offline'))
    if (todoOffline) {
      return [
        '❌ *ALARMA FALLIDA*',
        `Unidad: ${comunidad.nombre}`,
        `Nombre: ${cliente.nombre.toUpperCase()}`,
        `🆔 ${id}`,
        `Hora y fecha: ${fecha}`,
        '',
        ...resultLines,
      ].join('\n')
    }
    return [
      '🔔 *Activación grupal de ALARMA exitosa*',
      `Unidad: ${comunidad.nombre}`,
      `Nombre: ${cliente.nombre.toUpperCase()}`,
      `🆔 ${id}`,
      `Hora y fecha: ${fecha}`,
      '',
      ...resultLines,
    ].join('\n')
  }

  return null
}

// ── Constructores de mensajes ─────────────────────────────────────────────────

function buildComunidadesList(comunidades: Comunidad[]): string {
  const lista = comunidades.map((c, i) => `${i + 1}. ${c.nombre}`).join('\n')
  return `Tienes acceso a varias comunidades. Escribe el *numero* o *codigo* de la comunidad con la que quieres operar:\n\n${lista}`
}

function buildMenu(cliente: Cliente, comunidad: Comunidad, dispositivos: Dispositivo[], phone: string): string {
  const puertas = dispositivos.filter(d => d.tipo === 'PUERTA')
  const alarmas  = dispositivos.filter(d => d.tipo === 'ALARMA')
  const id = extractId(phone)
  let n = 1
  const opciones: string[] = []
  if (puertas.length > 0) { opciones.push(`${n}. 🚪 Activar puerta`); n++ }
  if (alarmas.length  > 0) { opciones.push(`${n}. 🚨 Activar alarma`); n++ }
  return [
    '✅ *Verificación exitosa*',
    '━━━━━━━━━━━━━━━━━━━━',
    '',
    `🆔 ${id}`,
    `👤 Nombre: ${cliente.nombre}`,
    `📱 Celular: ${cliente.celular}`,
    `🏘️ Comunidad: ${comunidad.nombre} (${comunidad.codigo})`,
    '',
    '¿Que deseas hacer?',
    '',
    opciones.join('\n'),
  ].join('\n')
}

function buildDispositivosList(dispositivos: Dispositivo[]): string {
  const lista = dispositivos.map((d, i) => `${i + 1}. ${d.nombre}`).join('\n')
  return `Esta comunidad tiene varios dispositivos. Escribe el *numero* del que deseas activar:\n\n${lista}`
}

function buildConfirmar(): string {
  return [
    '⚠️ No se pudo obtener la vista previa.',
    '¿Deseas abrir de todas formas?',
    '',
    '1. ✅ Confirmar',
    '2. ❌ Cancelar',
  ].join('\n')
}

function buildAlarmSelector(): string {
  return [
    'Activa la alarma segun tu emergencia:',
    '',
    '1. 🚓 Policia',
    '2. 🚒 Bomberos',
    '3. 🚑 Medicos',
  ].join('\n')
}
