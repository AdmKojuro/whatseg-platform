// ─── Configuración del agente de movimiento ───────────────────────────────
// Editar este archivo según la instalación.

module.exports = {

  // Lista de cámaras a monitorear
  cameras: [
    {
      serial:  '210235XLDPQ254000848',
      label:   'Cámara principal',
      // Probar .13 y .51 — la que responda primero gana (ver logs de inicio)
      // El # en la contraseña debe ir URL-encoded como %23 en la URL RTSP
      rtspUrl: 'rtsp://admin:Fede1983*%23@192.168.1.13:554/media/video1',
      rtspUrlAlt: 'rtsp://admin:Fede1983*%23@192.168.1.51:554/media/video1',
    },
    // Para agregar más cámaras copiar el bloque de arriba:
    // {
    //   serial:  'SERIAL_CAMARA_2',
    //   label:   'Cámara 2',
    //   rtspUrl: 'rtsp://admin:PASS@192.168.1.52:554/media/video1',
    // },
  ],

  // URL del webhook en el VPS
  webhookUrl: 'https://api.whatseg.com/api/ext/ezcloud/alarm-webhook',

  // Detección de movimiento
  snapIntervalMs:  2_000,   // ms entre capturas (2 s → latencia máxima ~4 s)
  motionThreshold: 12,      // diferencia promedio de píxeles 0-255 para considerar movimiento
  motionConfirm:   2,       // frames consecutivos antes de alertar
  cooldownMs:      60_000,  // mínimo entre alertas por cámara (60 s)

  // Calidad del snapshot que se envía por WhatsApp
  snapshotWidth:  640,
  snapshotHeight: 360,
}
