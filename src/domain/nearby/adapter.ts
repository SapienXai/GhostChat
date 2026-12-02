import { finalizeEvent, verifyEvent, type Event } from 'nostr-tools/pure'
import { isRegion } from './region'

export const NEARBY_CHAT = 20000
export const NEARBY_PRESENCE = 20001
export const MAX_TEXT = 1000
const hexKey = /^[0-9a-f]{64}$/
const hexSignature = /^[0-9a-f]{128}$/
const unsafeName = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu

export function displayName(text: string) {
  return text.replace(unsafeName, '').trim().slice(0, 32)
}

export function signNearby(
  region: string,
  secret: Uint8Array,
  now: number,
  message?: { text: string; name: string; manual: boolean }
) {
  const tags = [['g', region]]
  if (message?.name) tags.push(['n', displayName(message.name)])
  if (message?.manual) tags.push(['t', 'teleport'])
  return finalizeEvent(
    {
      kind: message ? NEARBY_CHAT : NEARBY_PRESENCE,
      created_at: now,
      tags,
      content: message?.text ?? ''
    },
    secret
  )
}

export function readNearby(value: unknown, region: string, now: number, maxAge = 150) {
  if (!value || typeof value !== 'object' || !isRegion(region)) return
  const event = value as Event
  if (
    (event.kind !== NEARBY_CHAT && event.kind !== NEARBY_PRESENCE) ||
    !Number.isSafeInteger(event.created_at) ||
    event.created_at < now - maxAge ||
    event.created_at > now + 30 ||
    typeof event.pubkey !== 'string' ||
    !hexKey.test(event.pubkey) ||
    typeof event.id !== 'string' ||
    !hexKey.test(event.id) ||
    typeof event.sig !== 'string' ||
    !hexSignature.test(event.sig) ||
    typeof event.content !== 'string' ||
    event.content.length > MAX_TEXT ||
    (event.kind === NEARBY_CHAT ? !event.content.trim() : event.content !== '') ||
    !Array.isArray(event.tags) ||
    event.tags.length > 16 ||
    !event.tags.every(
      (tag) =>
        Array.isArray(tag) && tag.length <= 4 && tag.every((part) => typeof part === 'string' && part.length <= 256)
    )
  )
    return
  const regions = event.tags.filter((tag) => tag[0] === 'g')
  if (regions.length !== 1 || regions[0]?.length !== 2 || regions[0]?.[1] !== region || !verifyEvent(event)) return
  return {
    id: event.id,
    author: event.pubkey,
    name: displayName(event.tags.find((tag) => tag[0] === 'n')?.[1] ?? '') || 'Guest',
    text: event.content,
    time: event.created_at * 1000,
    presence: event.kind === NEARBY_PRESENCE
  }
}
