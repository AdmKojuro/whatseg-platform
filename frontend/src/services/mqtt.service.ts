import api, { extApi } from './api'
import type { MqttDriver, MqttDevice, RegisterMqttDeviceInput, BrokerStatus } from '../types/mqtt'

export const mqttService = {
  getDrivers: () => api.get<MqttDriver[]>('/mqtt-devices/drivers'),
  getDevices: () => api.get<MqttDevice[]>('/mqtt-devices/devices'),
  register: (data: RegisterMqttDeviceInput) => extApi.post('/ext/mqtt-devices/register', data),
  // Route through backend-ext which cascades activaciones deletion before removing the device
  delete: (kind: string, deviceId: string) => extApi.delete(`/ext/mqtt-devices/devices/${kind}:${deviceId}`),
  // Update nombre/tipo/comunidad_id for an already-assigned device (main backend /configurar is 404)
  update: (id: string, data: { nombre?: string; tipo?: string; comunidad_id?: string }) => extApi.put(`/ext/dispositivos/${id}`, data),
  getBrokerStatus: () => api.get<BrokerStatus>('/mqtt-devices/broker/status'),
}
