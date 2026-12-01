import { finalizeEvent, getEventHash, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure'
import { createRumor, createSeal, createWrap, unwrapEvent } from 'nostr-tools/nip59'
import type { RoomId } from '@/utils/roomRouting'
import { isId, isKey, relayAvatar, validBody } from './channel'

export const DISCOVERY_KIND = 20627
const BIND_KIND = 20628
export const ROOM_PROTOCOL = 'ghostchat-unified-v1'
const encoder = new TextEncoder()
export const seconds = () => Math.floor(Date.now() / 1000)

export async function topicFor(room: RoomId) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(ROOM_PROTOCOL + '|' + room)))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function roomSecret(root: Uint8Array, topic: string) {
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(root), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign'
  ])
  for (let counter = 0; ; counter++) {
    const candidate = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, encoder.encode(ROOM_PROTOCOL + '|key|' + topic + '|' + counter))
    )
    try {
      getPublicKey(candidate)
      return candidate
    } catch {
      candidate.fill(0)
    }
  }
}

export function advertise(topic: string, key: Uint8Array) {
  return finalizeEvent({ kind: DISCOVERY_KIND, tags: [['t', topic]], content: '', created_at: seconds() }, key)
}

function fresh(event: { created_at: number }, age: number) {
  const now = seconds()
  return Number.isSafeInteger(event.created_at) && event.created_at >= now - age && event.created_at <= now + 15
}

function singleTag(tags: string[][], name: string, value: string) {
  return tags.length === 1 && tags[0]?.length === 2 && tags[0][0] === name && tags[0][1] === value
}

export function discover(event: Event, topic: string) {
  try {
    return event.kind === DISCOVERY_KIND &&
      event.content === '' &&
      singleTag(event.tags, 't', topic) &&
      isKey(event.pubkey) &&
      fresh(event, 55) &&
      verifyEvent(event)
      ? event.pubkey
      : undefined
  } catch {
    return undefined
  }
}

export function attest(topic: string, key: Uint8Array, source: string, target: string, nonce: string) {
  return finalizeEvent(
    {
      kind: BIND_KIND,
      created_at: seconds(),
      tags: [['t', topic]],
      content: JSON.stringify([source, target, nonce])
    },
    key
  )
}

export function verifiedPeer(event: Event, topic: string, source: string, target: string, nonce: string) {
  try {
    return event.kind === BIND_KIND &&
      singleTag(event.tags, 't', topic) &&
      event.content === JSON.stringify([source, target, nonce]) &&
      isKey(event.pubkey) &&
      fresh(event, 40) &&
      verifyEvent(event)
      ? event.pubkey
      : undefined
  } catch {
    return undefined
  }
}

export type RoomPayload =
  | { type: 'text'; id: string; body: string; name: string; avatar?: string }
  | { type: 'receipt'; id: string; token: string }
export type RoomText = Extract<RoomPayload, { type: 'text' }>
type DeliveredText = RoomText & { token: string }
type Payload = DeliveredText | Extract<RoomPayload, { type: 'receipt' }>

export function wrapRoomPacket(
  payload: Payload,
  key: Uint8Array,
  recipient: string,
  topic: string,
  membership?: Event
) {
  const rumor = createRumor(
    {
      kind: 14,
      tags: [
        ['p', recipient],
        ['t', topic],
        ['t', ROOM_PROTOCOL]
      ],
      content: JSON.stringify(membership ? { ...payload, membership } : payload)
    },
    key
  )
  return createWrap(createSeal(rumor, key, recipient), recipient)
}

export function readRoomPacket(
  event: Event,
  key: Uint8Array,
  recipient: string,
  topic: string,
  joinedAt: number
): { author: string; payload: Payload; membership?: Event } | undefined {
  try {
    if (
      event.kind !== 1059 ||
      event.content.length > 12000 ||
      !singleTag(event.tags, 'p', recipient) ||
      !verifyEvent(event)
    )
      return
    const rumor = unwrapEvent(event, key)
    if (
      rumor.kind !== 14 ||
      rumor.id !== getEventHash(rumor) ||
      !fresh(rumor, 120) ||
      rumor.created_at < joinedAt - 15 ||
      JSON.stringify(rumor.tags) !==
        JSON.stringify([
          ['p', recipient],
          ['t', topic],
          ['t', ROOM_PROTOCOL]
        ])
    )
      return
    const value = JSON.parse(rumor.content)
    if (!value || !isId(value.id) || !isId(value.token)) return
    if (value.type === 'receipt')
      return { author: rumor.pubkey, payload: { type: 'receipt', id: value.id, token: value.token } as Payload }
    if (value.type === 'text' && validBody(value.body) && typeof value.name === 'string' && value.name.length <= 60) {
      const membership = discover(value.membership, topic) === rumor.pubkey ? (value.membership as Event) : undefined
      return {
        author: rumor.pubkey,
        ...(membership ? { membership } : {}),
        payload: {
          type: 'text',
          id: value.id,
          body: value.body,
          name: value.name,
          ...(relayAvatar(value.avatar) ? { avatar: relayAvatar(value.avatar) } : {}),
          token: value.token
        } as Payload
      }
    }
  } catch {
    // A corrupt, foreign or impersonated envelope has no effects.
  }
}
