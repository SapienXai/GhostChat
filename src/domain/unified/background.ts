import { browser } from 'wxt/browser'
import type { Browser } from 'wxt/browser'
import { createStore, get, update } from 'idb-keyval'
import { generateSecretKey, getPublicKey, type Event } from 'nostr-tools/pure'
import { nanoid } from 'nanoid'
import { createDomainRoomId, GLOBAL_LOBBY_ROOM_ID, type RoomId } from '@/utils/roomRouting'
import { parseWebUrl } from '@/utils/sharedSiteInfo'
import { RELAYS, RelayTransport } from '../decentralized/RelayTransport'
import { consentKey, isId, relayAvatar, validBody, ROOM_RELAY_PORT, type RelayInput, type RelayOutput } from './channel'
import {
  advertise,
  attest,
  discover,
  DISCOVERY_KIND,
  readRoomPacket,
  roomSecret,
  seconds,
  topicFor,
  verifiedPeer,
  wrapRoomPacket
} from './protocol'

const identity = createStore('ghostchat-unified', 'identity')
const MAX_ROOMS = 4
const MAX_PEERS = 8
const MAX_TABS = 32
const MAX_PENDING = 8
const FALLBACK_MS = 2600
const DELIVERY_MS = 20_000
const LEASE_MS = 55_000
const ANNOUNCE_MS = 20_000
type Port = Browser.runtime.Port
type Session = {
  port: Port
  rtc: string
  bindings: Map<string, string>
}
type Pending = {
  origin: Session
  id: string
  body: string
  name: string
  avatar: string
  token: string
  started: number
  targets: Map<string, Event | null>
}
type Seen = { receipt: Event; expires: number; sendUntil: number }

const ensureIdentity = () => update<Uint8Array>('root', (existing) => existing ?? generateSecretKey(), identity)

async function openIdentity(topic: string) {
  await ensureIdentity()
  const root = await get<Uint8Array>('root', identity)
  if (!root) throw new Error('GhostChat identity is unavailable')
  try {
    return await roomSecret(root, topic)
  } finally {
    root.fill(0)
  }
}

class RelayRoom {
  readonly sessions = new Set<Session>()
  private readonly remote = new Map<string, number>()
  private readonly seen = new Map<string, Seen>()
  private readonly pending = new Map<string, Pending>()
  private readonly unsubscribe: (() => void)[] = []
  private readonly key: string
  private readonly start = seconds()
  private advertisedAt = 0
  private lastReply = 0

  constructor(
    private readonly topic: string,
    private readonly secret: Uint8Array,
    private readonly relays: RelayTransport[]
  ) {
    this.key = getPublicKey(secret)
    for (const relay of relays) {
      this.unsubscribe.push(
        relay.subscribe(
          't:' + topic.slice(0, 48),
          { kinds: [DISCOVERY_KIND], '#t': [topic], limit: 0 },
          this.onDiscovery
        ),
        relay.subscribe('p:' + topic.slice(0, 48), { kinds: [1059], '#p': [this.key], limit: 12 }, this.receive)
      )
    }
  }

  close() {
    this.unsubscribe.forEach((unsubscribe) => unsubscribe())
    this.sessions.clear()
    this.secret.fill(0)
  }

  add(session: Session) {
    this.sessions.add(session)
    this.send(session, { type: 'peers', keys: [...this.remote.keys()] })
  }

  remove(session: Session) {
    this.sessions.delete(session)
    for (const [id, pending] of this.pending) if (pending.origin === session) this.pending.delete(id)
  }

  private send(session: Session, message: RelayOutput) {
    try {
      session.port.postMessage(message)
      return true
    } catch {
      // runtime.onDisconnect releases the subscription.
      return false
    }
  }

  onInput(session: Session, data: RelayInput) {
    if (
      data.type === 'send' &&
      isId(data.id) &&
      validBody(data.body) &&
      typeof data.name === 'string' &&
      data.name.length <= 60
    ) {
      const id = session.rtc + ':' + data.id
      if (this.pending.has(id)) return
      if (this.pending.size >= MAX_PENDING || !this.remote.size) {
        this.send(session, { type: 'delivery', id: data.id, delivered: false })
        return
      }
      this.pending.set(id, {
        origin: session,
        id: data.id,
        body: data.body,
        name: data.name,
        avatar: relayAvatar(data.avatar),
        token: nanoid(),
        started: Date.now(),
        targets: new Map([...this.remote.keys()].map((key) => [key, null]))
      })
    } else if (data.type === 'receipt' && isId(data.peer) && isId(data.id)) {
      const key = session.bindings.get(data.peer)
      if (key) this.confirm(this.pending.get(session.rtc + ':' + data.id), key)
    } else if (data.type === 'unbind' && isId(data.peer)) {
      session.bindings.delete(data.peer)
    } else if (data.type === 'attest' && isId(data.peer) && isId(data.nonce)) {
      this.send(session, {
        type: 'proof',
        peer: data.peer,
        nonce: data.nonce,
        proof: attest(this.topic, this.secret, session.rtc, data.peer, data.nonce)
      })
    } else if (data.type === 'verify' && isId(data.peer) && isId(data.nonce) && session.bindings.size < 32) {
      const peer = verifiedPeer(data.proof, this.topic, data.peer, session.rtc, data.nonce)
      if (peer && peer !== this.key) {
        session.bindings.set(data.peer, peer)
        this.send(session, { type: 'bound', peer: data.peer, key: peer })
      }
    }
  }

  private publish(event: Event) {
    for (const relay of this.relays) relay.publish(event)
  }

  private announce(now: number) {
    this.advertisedAt = now
    this.publish(advertise(this.topic, this.secret))
  }

  private emitPeers() {
    const message: RelayOutput = { type: 'peers', keys: [...this.remote.keys()] }
    for (const session of this.sessions) this.send(session, message)
  }

  private onDiscovery = (event: Event) => {
    const peer = discover(event, this.topic)
    if (!peer || peer === this.key) return
    const known = this.remote.has(peer)
    if (!known && this.remote.size >= MAX_PEERS) return
    const now = Date.now()
    this.remote.set(peer, Math.max(this.remote.get(peer) ?? 0, event.created_at * 1000 + LEASE_MS))
    if (!known) {
      this.emitPeers()
      if (now - this.lastReply > 1500) {
        this.lastReply = now
        this.announce(now)
      }
    }
  }

  private receive = (event: Event) => {
    const message = readRoomPacket(event, this.secret, this.key, this.topic, this.start)
    if (!message || !this.remote.has(message.author)) return
    const { author, payload } = message
    if (payload.type === 'receipt') {
      for (const pending of this.pending.values()) {
        if (payload.id === pending.id && payload.token === pending.token) this.confirm(pending, author)
      }
      return
    }

    const id = author + ':' + payload.id
    let previous = this.seen.get(id)
    if (!previous) {
      if (this.seen.size >= 128) return
      let accepted = false
      for (const session of this.sessions) {
        accepted =
          this.send(session, {
            type: 'text',
            key: author,
            id: payload.id,
            body: payload.body,
            name: payload.name,
            avatar: payload.avatar ?? ''
          }) || accepted
      }
      if (!accepted) return
      previous = {
        receipt: wrapRoomPacket(
          { type: 'receipt', id: payload.id, token: payload.token },
          this.secret,
          author,
          this.topic
        ),
        expires: Date.now() + 145_000,
        sendUntil: Date.now() + DELIVERY_MS
      }
      this.seen.set(id, previous)
    }
    this.publish(previous.receipt)
  }

  private confirm(pending: Pending | undefined, key: string) {
    if (!pending?.targets.delete(key) || pending.targets.size) return
    this.pending.delete(pending.origin.rtc + ':' + pending.id)
    this.send(pending.origin, { type: 'delivery', id: pending.id, delivered: true })
  }

  tick(now: number, freshSocket = false) {
    if (freshSocket || now - this.advertisedAt >= ANNOUNCE_MS) this.announce(now)
    let changed = false
    for (const [key, expires] of this.remote) if (now >= expires) changed = this.remote.delete(key) || changed
    if (changed) this.emitPeers()

    for (const [id, pending] of this.pending) {
      if (now - pending.started >= DELIVERY_MS) {
        this.pending.delete(id)
        this.send(pending.origin, { type: 'delivery', id: pending.id, delivered: false })
      } else if (now - pending.started >= FALLBACK_MS) {
        for (const [key, wrapped] of pending.targets) {
          try {
            const event =
              wrapped ??
              wrapRoomPacket(
                {
                  type: 'text',
                  id: pending.id,
                  body: pending.body,
                  name: pending.name,
                  avatar: pending.avatar,
                  token: pending.token
                },
                this.secret,
                key,
                this.topic
              )
            if (!wrapped) pending.targets.set(key, event)
            this.publish(event)
          } catch {
            // Invalid elliptic curve points never produce encrypted output or delivery.
          }
        }
      }
    }
    for (const [id, seen] of this.seen) {
      if (now >= seen.expires) this.seen.delete(id)
      else if (now < seen.sendUntil) this.publish(seen.receipt)
    }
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
  let heartbeat: ReturnType<typeof setInterval> | undefined

  function tick(freshSocket = false) {
    const now = Date.now()
    for (const room of rooms.values()) if (room.sessions.size) room.tick(now, freshSocket)
  }

  function closeIdle() {
    if (rooms.size || opening.size) return
    relays.forEach((relay) => relay.close())
    relays = []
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
              if (state === 'subscribed') tick(true)
            })
        )
        heartbeat = setInterval(tick, 1000)
      }
      const room = new RelayRoom(topic, secret, relays)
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
    if (sender?.id !== browser.runtime.id || sender.frameId !== 0 || sender.tab?.id === undefined || !url) {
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
        if (!room || closed || rooms.get(id) !== room || room.sessions.size >= MAX_TABS) {
          if (room && !room.sessions.size && rooms.get(id) === room) {
            rooms.delete(id)
            room.close()
            closeIdle()
          }
          if (!closed) port.disconnect()
          return
        }
        const session = { port, rtc: data.rtc, bindings: new Map<string, string>() }
        attachment = { id, room, session }
        room.add(session)
        room.tick(Date.now(), true)
      } catch {
        if (!closed) port.disconnect()
      }
    })
  })
}
