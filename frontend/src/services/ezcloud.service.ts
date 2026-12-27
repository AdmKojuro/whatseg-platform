import api from './api'

export interface CuentaEzcloud {
  id: string
  nombre: string
  app_key: string
  app_secret: string
  base_url: string
  activa: boolean
  created_at: string
  updated_at: string
}

export interface CreateCuentaEzcloudInput {
  nombre: string
  app_key: string
  app_secret: string
  base_url?: string
}

export const ezcloudService = {
  listarCuentas: () => api.get<CuentaEzcloud[]>('/ext/ezcloud/cuentas'),
  crearCuenta: (data: CreateCuentaEzcloudInput) => api.post<CuentaEzcloud>('/ext/ezcloud/cuentas', data),
  actualizarCuenta: (id: string, data: Partial<CreateCuentaEzcloudInput & { activa: boolean }>) =>
    api.put<CuentaEzcloud>(`/ext/ezcloud/cuentas/${id}`, data),
  eliminarCuenta: (id: string) => api.delete(`/ext/ezcloud/cuentas/${id}`),
  getStream: (serial: string, channel?: string) =>
    api.get<{ url: string }>(`/ext/ezcloud/stream/${serial}`, { params: { channel } }),
  getSnapshot: (serial: string, channel = '1') =>
    api.get<{ url: string }>(`/ext/ezcloud/snapshot/${serial}/${channel}`),
  setAlertas: (serial: string, activas: boolean) =>
    api.put<{ ok: boolean; alertas_activas: boolean }>(`/ext/ezcloud/alertas/${serial}`, { activas }),
  getProteccionClientes: (comunidadId: string) =>
    api.get<{ cliente_id: string; activa: boolean }[]>('/ext/ezcloud/proteccion-clientes', { params: { comunidad_id: comunidadId } }),
  setProteccionCliente: (clienteId: string, comunidadId: string, activa: boolean) =>
    api.put<{ ok: boolean }>('/ext/ezcloud/proteccion-clientes', { cliente_id: clienteId, comunidad_id: comunidadId, activa }),
}
