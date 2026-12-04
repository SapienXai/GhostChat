import { browser } from 'wxt/browser'
import { createStore, get, update } from 'idb-keyval'
import { generateSecretKey } from 'nostr-tools/pure'
import { createDomainRoomId, GLOBAL_LOBBY_ROOM_ID, type RoomId } from '@/utils/roomRouting'
import { parseWebUrl } from '@/utils/sharedSiteInfo'
import { RELAYS, RelayTransport, type RelayStatus } from '../decentralized/RelayTransport'
import { consentKey, isId, ROOM_RELAY_PORT, type RelayInput } from './channel'
import { roomSecret, topicFor } from './protocol'
import { RelayRoom, type Session } from './RelayRoom'

const identity = createStore('ghostchat-unified', 'identity')
const MAX_ROOMS = 4

const ensureIdentity = () => update<Uint8Array>('root', (existing) => existing ?? generateSecretKey(), identity)

export async function openIdentity(topic: string) {
  await ensureIdentity()
  const root = await get<Uint8Array>('root', identity)
  if (!root) throw new Error('GhostChat identity is unavailable')
  try {
    return await roomSecret(root, topic)
  } finally {
    root.fill(0)
  }
}

export function installUnifiedRooms() {
  browser.runtime.onInstalled.addListener(() => {
    void ensureIdentity().catch(() => {})
  })
  const rooms = new Map<RoomId, RelayRoom>()
  const opening = new Map<RoomId, Promise<RelayRoom | undefined>>()
  const generation = new Map<RoomId, number>()
  let relays: RelayTransport[] = []
  const relayStates = new Map<string, RelayStatus>()
  let heartbeat: ReturnType<typeof setInterval> | undefined

  function tick(freshSocket = false) {
    const now = Date.now()
    for (const room of rooms.values()) if (room.sessions.size) room.tick(now, freshSocket)
  }

  function closeIdle() {
    if (rooms.size || opening.size) return
    relays.forEach((relay) => relay.close())
    relays = []
    relayStates.clear()
    clearInterval(heartbeat)
    heartbeat = undefined
  }

  function detach(id: RoomId, room: RelayRoom, session: Session) {
    room.remove(session)
    if (!room.sessions.size && rooms.get(id) === room) {
      rooms.delete(id)
      room.close()
      closeIdle()
    }
  }

  function watchRoom(id: RoomId) {
    const selected = rooms.get(id)
    if (selected) return Promise.resolve(selected)
    const inProgress = opening.get(id)
    if (inProgress) return inProgress
    if (rooms.size + opening.size >= MAX_ROOMS) return Promise.resolve(undefined)
    const version = generation.get(id) ?? 0
    const task = (async () => {
      const topic = await topicFor(id)
      const secret = await openIdentity(topic)
      const key = consentKey(id)
      if ((await browser.storage.local.get(key))[key] !== true || (generation.get(id) ?? 0) !== version) {
        secret.fill(0)
        return
      }
      if (!relays.length) {
        relays = RELAYS.map(
          (url) =>
            new RelayTransport(url, (state) => {
              const previous = relayStates.get(url)
              if (previous === state) return
              relayStates.set(url, state)
              for (const room of rooms.values()) room.setAvailability(availableRelays())
              if (state === 'subscribed') tick(true)
            })
        )
        heartbeat = setInterval(tick, 1000)
      }
      const room = new RelayRoom(topic, secret, relays)
      room.setAvailability(availableRelays())
      rooms.set(id, room)
      return room
    })().finally(() => {
      opening.delete(id)
      generation.delete(id)
      closeIdle()
    })
    opening.set(id, task)
    return task
  }

  function availableRelays() {
    return [...relayStates.values()].filter((state) => state === 'subscribed').length
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    for (const id of new Set([...opening.keys(), ...rooms.keys()])) {
      if (!changes[consentKey(id)] || changes[consentKey(id)]?.newValue === true) continue
      if (opening.has(id)) generation.set(id, (generation.get(id) ?? 0) + 1)
      const room = rooms.get(id)
      if (!room) continue
      rooms.delete(id)
      const ports = [...room.sessions].map(({ port }) => port)
      room.close()
      for (const port of ports) port.disconnect()
    }
    closeIdle()
  })

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== ROOM_RELAY_PORT) return
    const sender = port.sender
    const url = parseWebUrl(sender?.url)
    const tabId = sender?.tab?.id
    if (sender?.id !== browser.runtime.id || sender.frameId !== 0 || tabId === undefined || !url) {
      port.disconnect()
      return
    }

    let closed = false
    let joined = false
    let attachment: { id: RoomId; room: RelayRoom; session: Session } | undefined
    let frameCount = 0
    let since = Date.now()
    port.onDisconnect.addListener(() => {
      closed = true
      if (attachment) detach(attachment.id, attachment.room, attachment.session)
    })
    port.onMessage.addListener(async (data: RelayInput) => {
      if (closed || !data || typeof data.type !== 'string') return
      const now = Date.now()
      if (now - since > 10000) {
        frameCount = 0
        since = now
      }
      if (++frameCount > 90) {
        if (attachment) detach(attachment.id, attachment.room, attachment.session)
        port.disconnect()
        return
      }
      if (attachment) {
        attachment.room.onInput(attachment.session, data)
        return
      }
      if (joined || data.type !== 'join' || !isId(data.rtc)) return
      joined = true
      const id = data.room
      if (id !== GLOBAL_LOBBY_ROOM_ID && id !== createDomainRoomId(url.hostname)) {
        port.disconnect()
        return
      }
      const key = consentKey(id)
      try {
        if ((await browser.storage.local.get(key))[key] !== true || closed) {
          if (!closed) port.disconnect()
          return
        }
        const room = await watchRoom(id)
        if (!room || closed || rooms.get(id) !== room) {
          if (room && !room.sessions.size && rooms.get(id) === room) {
            rooms.delete(id)
            room.close()
            closeIdle()
          }
          if (!closed) port.disconnect()
          return
        }
        const session = { port, tabId, rtc: data.rtc, bindings: new Map<string, string>() }
        if (!room.add(session)) {
          port.disconnect()
          return
        }
        attachment = { id, room, session }
        room.tick(Date.now(), true)
      } catch {
        if (!closed) port.disconnect()
      }
    })
  })
}
