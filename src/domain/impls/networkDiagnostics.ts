export const NETWORK_DIAGNOSTICS_KEY = 'ghostchat.networkDiagnostics.v1'

export type NetworkEvent =
  | 'socket-connected'
  | 'signaling-ready'
  | 'signaling-retry'
  | 'room-joined'
  | 'remote-discovered'
  | 'offer-sent'
  | 'answer-sent'
  | 'ice-sent'
  | 'offer-received'
  | 'answer-received'
  | 'ice-received'
  | 'negotiation-timeout'
  | 'channel-open'
  | 'profile-ready'
  | 'profile-timeout'
  | 'room-reannounce'
  | 'peer-lost'
  | 'delivery-queued'
  | 'delivery-acknowledged'
  | 'delivery-unconfirmed'

let enabled = false
const counts: Partial<Record<NetworkEvent, number>> = {}

export function enableNetworkDiagnostics(value: unknown) {
  enabled = value === true
}

export function recordNetworkEvent(event: NetworkEvent) {
  if (!enabled) return
  counts[event] = Math.min(65535, (counts[event] ?? 0) + 1)
  console.info('[GhostChat network]', event, counts[event])
}
