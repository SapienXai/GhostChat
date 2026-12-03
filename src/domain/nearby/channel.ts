export const NEARBY_PORT = 'ghostchat.nearby.v1'
export const NEARBY_ACTIVITY_PORT = 'ghostchat.nearby.activity.v1'
export const NEARBY_FRAME_READY = 'ghostchat.nearby.frame-ready'
export const blockedKey = 'ghostchat.nearby.blocked.v1'
export const NEARBY_HISTORY_LIMIT = 120

export type NearbyInput =
  | { type: 'join'; region: string; frameToken?: string }
  | { type: 'publish'; text: string; manual: boolean; name: string }
  | { type: 'ping' }

export type Publication = 'Publishing' | 'Published' | 'Publish unconfirmed'
export type NearbyMessage = {
  id: string
  author: string
  name: string
  text: string
  time: number
  own: boolean
  publication?: Publication
}

export type NearbyOutput =
  | { type: 'status'; connected: number; observed: number; offline: boolean; unavailable: boolean }
  | { type: 'history'; messages: NearbyMessage[] }
  | { type: 'message'; message: NearbyMessage; submitted?: boolean }
  | { type: 'publication'; id: string; state: Publication }
  | { type: 'error'; text: string; terminal?: boolean }
