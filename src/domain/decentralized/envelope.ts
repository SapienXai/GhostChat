import { createRumor, createSeal, createWrap, unwrapEvent } from 'nostr-tools/nip59'
import { getConversationKey } from 'nostr-tools/nip44'
import { getEventHash, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import type { Event } from 'nostr-tools/pure'

export const MAX_MESSAGE_LENGTH = 1000
export const MAX_FRAME_LENGTH = 16_384
export const MAX_MESSAGE_AGE = 120
const CLOCK_SKEW = 15
const ROOM_KIND = 14
const WRAP_KIND = 1059
const PROTOCOL = 'ghostchat-private-pair-v1'
const hexId = /^[a-f0-9]{64}$/

export type Payload = { type: 'message'; text: string } | { type: 'receipt'; id: string }

export function validPublicKey(key: string) {
  return hexId.test(key)
}

export async function privateRoomId(secret: Uint8Array, peer: string) {
  const shared = getConversationKey(secret, peer)
  const input = new Uint8Array([...new TextEncoder().encode(PROTOCOL), ...shared])
  try {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
    return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
  } finally {
    input.fill(0)
    shared.fill(0)
  }
}

export function seal(payload: Payload, secret: Uint8Array, peer: string) {
  const rumor = createRumor(
    {
      kind: ROOM_KIND,
      tags: [
        ['p', peer],
        ['t', PROTOCOL]
      ],
      content: JSON.stringify(payload)
    },
    secret
  )
  return createWrap(createSeal(rumor, secret, peer), peer)
}

export function open(wrap: Event, secret: Uint8Array, peer: string, started: number): Payload | undefined {
  const recipient = getPublicKey(secret)
  const now = Math.floor(Date.now() / 1000)
  try {
    if (
      wrap?.kind !== WRAP_KIND ||
      typeof wrap.content !== 'string' ||
      wrap.content.length > MAX_FRAME_LENGTH ||
      wrap.tags.length !== 1 ||
      wrap.tags[0]?.[0] !== 'p' ||
      wrap.tags[0]?.[1] !== recipient ||
      !verifyEvent(wrap)
    )
      return
    // unwrapEvent verifies the signed seal and binds the rumor author to that signature.
    const rumor = unwrapEvent(wrap, secret)
    if (
      rumor.kind !== ROOM_KIND ||
      rumor.pubkey !== peer ||
      rumor.id !== getEventHash(rumor) ||
      !Number.isSafeInteger(rumor.created_at) ||
      rumor.created_at < Math.max(started, now - MAX_MESSAGE_AGE) - CLOCK_SKEW ||
      rumor.created_at > now + CLOCK_SKEW ||
      !rumor.tags.some(([name, value]) => name === 'p' && value === recipient) ||
      !rumor.tags.some(([name, value]) => name === 't' && value === PROTOCOL)
    )
      return

    const payload = JSON.parse(rumor.content)
    if (payload?.type === 'receipt' && typeof payload.id === 'string' && hexId.test(payload.id)) {
      return { type: 'receipt', id: payload.id }
    }
    if (
      payload?.type === 'message' &&
      typeof payload.text === 'string' &&
      payload.text.length <= MAX_MESSAGE_LENGTH &&
      payload.text.trim()
    )
      return { type: 'message', text: payload.text }
  } catch {
    // Untrusted, malformed or unauthentic events never reach the conversation.
  }
}
