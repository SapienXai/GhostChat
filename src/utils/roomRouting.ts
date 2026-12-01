import { parse } from 'tldts'
import stringToHex from './stringToHex'

export const GLOBAL_LOBBY_ROOM_ID = 'room:global' as const
const DOMAIN_ROOM_PREFIX = 'room:domain:' as const

export type DomainRoomId = `${typeof DOMAIN_ROOM_PREFIX}${string}`
export type RoomId = typeof GLOBAL_LOBBY_ROOM_ID | DomainRoomId

export type ParsedRoomId =
  | { type: 'global'; roomId: typeof GLOBAL_LOBBY_ROOM_ID }
  | { type: 'domain'; roomId: DomainRoomId; hostname: string }

export function exactRoomHostname(value: string) {
  const input = value.trim()
  if (!input || /[\\%\s]/.test(input)) return ''
  try {
    const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`)
    if (url.username || url.password) return ''
    const hostname = url.hostname.replace(/\.$/, '')
    if (hostname.startsWith('[')) return hostname
    return hostname.length <= 253 &&
      hostname.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
      ? hostname
      : ''
  } catch {
    return ''
  }
}

export function normalizeRoomHostname(value: string) {
  const hostname = exactRoomHostname(value)
  if (!hostname) return ''
  const result = parse(hostname, { allowPrivateDomains: true, extractHostname: false })
  return ((result.isIcann || result.isPrivate) && result.domain) || hostname
}

export const createDomainRoomId = (hostname: string): DomainRoomId =>
  `${DOMAIN_ROOM_PREFIX}${normalizeRoomHostname(hostname)}`

export const getCurrentDomainRoomId = (): DomainRoomId => createDomainRoomId(document.location.hostname)

export const parseRoomId = (roomId: string): ParsedRoomId | null => {
  if (roomId === GLOBAL_LOBBY_ROOM_ID) return { type: 'global', roomId }
  if (!roomId.startsWith(DOMAIN_ROOM_PREFIX)) return null
  const hostname = normalizeRoomHostname(roomId.slice(DOMAIN_ROOM_PREFIX.length))
  return hostname ? { type: 'domain', roomId: `${DOMAIN_ROOM_PREFIX}${hostname}`, hostname } : null
}

export function canonicalStoredRoomId(roomId: string | undefined) {
  if (!roomId) return roomId
  const parsed = parseRoomId(roomId)
  return parsed?.type === 'domain' ? parsed.roomId : roomId
}

export const toTransportRoomId = (roomId: RoomId) => {
  // Keep the v2 packet format. A new Local namespace prevents legacy peers from
  // replaying per-host history to peers admitted by the broader domain rule.
  return stringToHex(roomId === GLOBAL_LOBBY_ROOM_ID ? `v2:${roomId}` : `v2:unified:${roomId}`)
}
