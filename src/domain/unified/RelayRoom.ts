import { getPublicKey, type Event } from 'nostr-tools/pure'
import type { RelayTransport } from '../decentralized/RelayTransport'
import { isId, isKey, relayAvatar, validBody, type RelayInput, type RelayOutput } from './channel'
import {
  advertise,
  attest,
  discover,
  DISCOVERY_KIND,
  readRoomPacket,
  seconds,
  verifiedPeer,
  wrapRoomPacket
} from './protocol'

const MAX_PEERS = 8
const MAX_PENDING = 8
const MAX_TABS = 32
const FALLBACK_MS = 2600
const RETRANSMIT_MS = 6000
const DELIVERY_MS = 20_000
const LEASE_MS = 55_000
const ANNOUNCE_MS = 20_000
export type Session = {
  port: { postMessage: (message: RelayOutput) => void; disconnect: () => void }
  tabId: number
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
  targets?: Map<string, { event: Event; created: number } | null>
  receipts: Set<string>
  viaRelay?: true
}
type Held = { message: NonNullable<ReturnType<typeof readRoomPacket>>; until: number }
type Seen = {
  token: string
  offered: Set<Session>
  receipt?: Event
  expires: number
  sendUntil: number
  receivedAt: number
}

export class RelayRoom {
  readonly sessions = new Set<Session>()
  private readonly remote = new Map<string, number>()
  private readonly held = new Map<string, Held>()
  private readonly seen = new Map<string, Seen>()
  private readonly pending = new Map<string, Pending>()
  private readonly unsubscribe: (() => void)[] = []
  private readonly key: string
  private readonly start = seconds()
  private advertisedAt = 0
  private lastReply = 0
  private connectedRelays = 0

  constructor(
    private readonly topic: string,
    private readonly secret: Uint8Array,
    private readonly relays: Pick<RelayTransport, 'subscribe' | 'publish'>[]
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
    for (const old of this.sessions) {
      if (old.tabId !== session.tabId || old.rtc !== session.rtc) continue
      // A resumed tab may reconnect before the old port's disconnect reaches the worker.
      this.remove(old)
      old.port.disconnect()
      break
    }
    if (this.sessions.size >= MAX_TABS) return false
    this.sessions.add(session)
    this.send(session, { type: 'peers', keys: [...this.remote.keys()] })
    this.send(session, { type: 'availability', count: this.connectedRelays })
    return true
  }

  remove(session: Session) {
    this.sessions.delete(session)
    for (const [id, pending] of this.pending) if (pending.origin === session) this.pending.delete(id)
    for (const seen of this.seen.values()) seen.offered.delete(session)
  }

  setAvailability(count: number) {
    if (count === this.connectedRelays) return
    this.connectedRelays = count
    for (const session of this.sessions) this.send(session, { type: 'availability', count })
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
    if (!this.sessions.has(session)) return
    if (
      data.type === 'send' &&
      isId(data.id) &&
      isId(data.token) &&
      validBody(data.body) &&
      typeof data.name === 'string' &&
      data.name.length <= 60
    ) {
      const id = this.pendingKey(session, data.id)
      if (this.pending.has(id)) return
      if (this.pending.size >= MAX_PENDING) {
        this.send(session, { type: 'delivery', id: data.id, delivered: false })
        return
      }
      this.pending.set(id, {
        origin: session,
        id: data.id,
        body: data.body,
        name: data.name,
        avatar: relayAvatar(data.avatar),
        token: data.token,
        started: Date.now(),
        targets: this.remote.size ? new Map([...this.remote.keys()].map((key) => [key, null])) : undefined,
        receipts: new Set()
      })
    } else if (data.type === 'cancel' && isId(data.id)) {
      this.pending.delete(this.pendingKey(session, data.id))
    } else if (data.type === 'received' && isId(data.id) && isKey(data.key)) {
      const entry = this.seen.get(data.key + ':' + data.id)
      if (!entry?.offered.has(session)) return
      entry.offered.clear()
      entry.receipt = wrapRoomPacket(
        { type: 'receipt', id: data.id, token: entry.token },
        this.secret,
        data.key,
        this.topic
      )
      entry.expires = Date.now() + 145_000
      entry.sendUntil = Date.now() + DELIVERY_MS
      this.publish(entry.receipt)
    } else if (data.type === 'receipt' && isId(data.peer) && isId(data.id)) {
      const pending = this.pending.get(this.pendingKey(session, data.id))
      if (!pending || pending.receipts.size >= 32) return
      pending.receipts.add(data.peer)
      const key = session.bindings.get(data.peer)
      if (key) this.confirm(pending, key)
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
        for (const pending of this.pending.values()) {
          if (pending.origin === session && pending.receipts.has(data.peer)) this.confirm(pending, peer)
        }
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
      for (const [id, held] of this.held) {
        if (held.message.author !== peer) continue
        this.held.delete(id)
        if (held.until > now) this.accept(held.message)
      }
      if (now - this.lastReply > 1500) {
        this.lastReply = now
        this.announce(now)
      }
    }
  }

  private receive = (event: Event) => {
    const message = readRoomPacket(event, this.secret, this.key, this.topic, this.start)
    if (!message || message.author === this.key) return
    if (message.payload.type === 'text' && !this.remote.has(message.author)) {
      if (message.membership) this.onDiscovery(message.membership)
      if (!this.remote.has(message.author)) {
        if (this.held.size < 24 && !this.held.has(event.id)) {
          this.held.set(event.id, { message, until: Date.now() + 12000 })
        }
        return
      }
    }
    this.accept(message)
  }

  private accept(message: NonNullable<ReturnType<typeof readRoomPacket>>) {
    const { author, payload } = message
    if (payload.type === 'receipt') {
      for (const pending of this.pending.values()) {
        if (payload.id === pending.id && payload.token === pending.token) this.confirm(pending, author, true)
      }
      return
    }

    const id = author + ':' + payload.id
    const now = Date.now()
    let previous = this.seen.get(id)
    if (!previous) {
      if (this.seen.size >= 128) return
      previous = { token: payload.token, offered: new Set(), expires: now + DELIVERY_MS, sendUntil: 0, receivedAt: now }
      this.seen.set(id, previous)
    }
    if (previous.token !== payload.token) return
    if (previous.receipt) {
      if (now - previous.receivedAt >= RETRANSMIT_MS) {
        previous.receivedAt = now
        previous.receipt = wrapRoomPacket(
          { type: 'receipt', id: payload.id, token: payload.token },
          this.secret,
          author,
          this.topic
        )
      }
      this.publish(previous.receipt)
      return
    }
    for (const session of this.sessions) {
      if (previous.offered.has(session)) continue
      if (
        this.send(session, {
          type: 'text',
          key: author,
          id: payload.id,
          body: payload.body,
          name: payload.name,
          avatar: payload.avatar ?? ''
        })
      )
        previous.offered.add(session)
    }
  }

  private confirm(pending: Pending | undefined, key: string, viaRelay?: true) {
    if (!pending?.targets?.delete(key)) return
    if (viaRelay) pending.viaRelay = true
    if (pending.targets.size) return
    this.pending.delete(this.pendingKey(pending.origin, pending.id))
    this.send(pending.origin, { type: 'delivery', id: pending.id, delivered: true, viaRelay: pending.viaRelay })
  }

  private pendingKey(session: Session, id: string) {
    return `${session.tabId}:${session.rtc}:${id}`
  }

  tick(now: number, freshSocket = false) {
    if (freshSocket || now - this.advertisedAt >= ANNOUNCE_MS) this.announce(now)
    let changed = false
    for (const [key, expires] of this.remote) if (now >= expires) changed = this.remote.delete(key) || changed
    if (changed) this.emitPeers()

    for (const [id, held] of this.held) if (now >= held.until) this.held.delete(id)
    for (const [id, pending] of this.pending) {
      if (!pending.targets) {
        if (this.remote.size) {
          pending.targets = new Map([...this.remote.keys()].map((key) => [key, null]))
          for (const rtc of pending.receipts) {
            const key = pending.origin.bindings.get(rtc)
            if (key) this.confirm(pending, key)
          }
          if (!pending.targets.size) continue
        } else {
          if (now - pending.started >= DELIVERY_MS || (pending.receipts.size && now - pending.started >= 4_000)) {
            this.pending.delete(id)
            this.send(pending.origin, {
              type: 'delivery',
              id: pending.id,
              delivered: pending.receipts.size > 0
            })
          }
          continue
        }
      }
      if (now - pending.started >= DELIVERY_MS) {
        this.pending.delete(id)
        this.send(pending.origin, { type: 'delivery', id: pending.id, delivered: false })
      } else if (now - pending.started >= FALLBACK_MS) {
        for (const [key, wrapped] of pending.targets) {
          try {
            let outgoing = wrapped
            if (!outgoing || now - outgoing.created >= RETRANSMIT_MS) {
              const event = wrapRoomPacket(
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
                this.topic,
                advertise(this.topic, this.secret)
              )
              outgoing = { event, created: now }
              pending.targets.set(key, outgoing)
            }
            this.publish(outgoing.event)
          } catch {
            // Invalid elliptic curve points never produce encrypted output or delivery.
          }
        }
      }
    }
    for (const [id, seen] of this.seen) {
      if (now >= seen.expires) this.seen.delete(id)
      else if (seen.receipt && now < seen.sendUntil) this.publish(seen.receipt)
    }
  }
}
