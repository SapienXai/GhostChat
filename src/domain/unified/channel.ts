import type { Event } from 'nostr-tools/pure'
import type { RoomId } from '@/utils/roomRouting'

export const ROOM_RELAY_PORT = 'ghostchat.room-relay.v1'
export const consentKey = (room: RoomId) => 'ghostchat.relay-consent.v1:' + room

export type RelayInput =
  | { type: 'join'; room: RoomId; rtc: string }
  | { type: 'send'; id: string; body: string; name: string; avatar: string; token: string }
  | { type: 'cancel'; id: string }
  | { type: 'received'; id: string; key: string }
  | { type: 'attest'; peer: string; nonce: string }
  | { type: 'verify'; peer: string; nonce: string; proof: Event }
  | { type: 'receipt'; peer: string; id: string }
  | { type: 'unbind'; peer: string }

export type RelayOutput =
  | { type: 'peers'; keys: string[] }
  | { type: 'availability'; count: number }
  | { type: 'text'; key: string; id: string; body: string; name: string; avatar: string }
  | { type: 'delivery'; id: string; delivered: boolean; viaRelay?: true }
  | { type: 'proof'; peer: string; nonce: string; proof: Event }
  | { type: 'bound'; peer: string; key: string }

const encoder = new TextEncoder()
const MAX_BODY_BYTES = 1600
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/
const hexPattern = /^[a-f0-9]{64}$/
export const isId = (value: unknown): value is string => typeof value === 'string' && idPattern.test(value)
export const isKey = (value: unknown): value is string => typeof value === 'string' && hexPattern.test(value)
export const validBody = (text: unknown): text is string =>
  typeof text === 'string' &&
  !!text.trim() &&
  text.length <= MAX_BODY_BYTES &&
  encoder.encode(text).length <= MAX_BODY_BYTES &&
  !/\bdata:/i.test(text)

export const relayUserId = (key: string) => 'nostr_' + key
export const isRelayUserId = (id: string) => /^nostr_[a-f0-9]{64}$/.test(id)

export function relayAvatar(value: unknown) {
  return typeof value === 'string' &&
    value.length <= 1600 &&
    /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/]+=*$/i.test(value)
    ? value
    : ''
}
