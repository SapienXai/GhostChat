const STUN_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }]
export const TURN_CONFIGURATION_KEY = 'ghostchat.turn.v1'

interface TurnConfiguration {
  urls: string[]
  username: string
  credential: string
  expiresAt: number
  relayOnly: boolean
}

export function parseTurnConfiguration(value: unknown, now = Date.now()): TurnConfiguration | undefined {
  if (typeof value !== 'object' || value === null) return
  const { urls, username, credential, expiresAt, relayOnly } = value as Partial<TurnConfiguration>
  if (
    !Array.isArray(urls) ||
    urls.length < 1 ||
    urls.length > 3 ||
    !urls.every(
      (url) =>
        typeof url === 'string' &&
        url.length <= 255 &&
        /^turns?:([a-z\d.-]+|\[[a-f\d:]+\])(?::[1-9]\d{0,4})?(?:\?transport=(?:tcp|udp))?$/i.test(url)
    ) ||
    typeof username !== 'string' ||
    !username ||
    username.length > 512 ||
    typeof credential !== 'string' ||
    !credential ||
    credential.length > 512 ||
    typeof expiresAt !== 'number' ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= now ||
    expiresAt > now + 24 * 60 * 60 * 1000 ||
    typeof relayOnly !== 'boolean'
  )
    return

  return { urls: [...urls], username, credential, expiresAt, relayOnly }
}

export function rtcConfiguration(turn?: TurnConfiguration, now = Date.now()): RTCConfiguration {
  if (!turn || turn.expiresAt <= now) return { iceServers: STUN_SERVERS }
  const server = { urls: turn.urls, username: turn.username, credential: turn.credential }
  return turn.relayOnly
    ? { iceServers: [server], iceTransportPolicy: 'relay' }
    : { iceServers: [...STUN_SERVERS, server] }
}
