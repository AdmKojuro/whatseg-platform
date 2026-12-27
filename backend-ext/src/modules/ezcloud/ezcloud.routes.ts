import { Router } from 'express'
import type { Request, Response, NextFunction } from 'express'
import { authMiddleware, requireRole } from '../../shared/middleware/auth.middleware'
import * as ctrl from './ezcloud.controller'

const router = Router()

/** Lightweight API-key check for internal bot calls (no JWT required) */
function internalApiKey(req: Request, res: Response, next: NextFunction) {
  const key = req.headers['x-api-key']
  if (!key || key !== process.env.API_KEY) return res.status(401).json({ error: 'Unauthorized' })
  next()
}

// Cuentas EZCloud — solo SUPERADMIN puede crear/editar/eliminar
router.get('/cuentas', authMiddleware, ctrl.listarCuentasHandler)
router.post('/cuentas', authMiddleware, requireRole('SUPERADMIN'), ctrl.crearCuentaHandler)
router.put('/cuentas/:id', authMiddleware, requireRole('SUPERADMIN'), ctrl.actualizarCuentaHandler)
router.delete('/cuentas/:id', authMiddleware, requireRole('SUPERADMIN'), ctrl.eliminarCuentaHandler)

// Sincronización — SUPERADMIN o ADMIN
router.post('/sync', authMiddleware, requireRole('SUPERADMIN', 'ADMIN'), ctrl.syncHandler)

// Stream y snapshot (autenticados)
router.get('/stream/:serial', authMiddleware, ctrl.streamHandler)
router.get('/snapshot/:serial/:channel', authMiddleware, ctrl.snapshotHandler)
router.get('/snapshot/:serial', authMiddleware, ctrl.snapshotHandler)

// Alertas de movimiento — habilitar/deshabilitar por cámara
router.put('/alertas/:serial', authMiddleware, requireRole('SUPERADMIN', 'ADMIN'), ctrl.setAlertasHandler)

// PROTECCION por cliente — qué clientes reciben alertas de movimiento en una comunidad
router.get('/proteccion-clientes', authMiddleware, requireRole('SUPERADMIN', 'ADMIN'), ctrl.getProteccionClientesHandler)
router.put('/proteccion-clientes', authMiddleware, requireRole('SUPERADMIN', 'ADMIN'), ctrl.setProteccionClienteHandler)

// MI-PROTECCION — cliente gestiona su propia suscripción desde wa-bot
router.get('/mi-proteccion', internalApiKey, ctrl.getMiProteccionHandler)
router.put('/mi-proteccion', internalApiKey, ctrl.setMiProteccionHandler)

// PROTECCION — consulta y toggle para wa-bot (autenticado con API key interna)
router.get('/proteccion', internalApiKey, ctrl.proteccionStatusHandler)
router.put('/proteccion', internalApiKey, ctrl.proteccionToggleHandler)

// Alarm webhook — called by EZCloud/Uniview cloud when motion is detected (no auth)
// Register this URL in EZCloud: https://api.whatseg.com/api/ext/ezcloud/alarm-webhook
router.post('/alarm-webhook', ctrl.alarmWebhookHandler)

// Clip upload — camera pushes a video file (multipart/form-data) when alarm fires
// Configure in camera: Event → Alarm Recording Upload → URL = https://api.whatseg.com/api/ext/ezcloud/clip-upload
router.post('/clip-upload', ctrl.clipUploadHandler)

export default router
