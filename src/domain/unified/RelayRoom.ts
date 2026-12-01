import { getPublicKey, type Event } from 'nostr-tools/pure'
import { nanoid } from 'nanoid'
import type { RelayTransport } from '../decentralized/RelayTransport'
import { isId, relayAvatar, validBody, type RelayInput, type RelayOutput } from './channel'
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
const FALLBACK_MS = 2600
const DELIVERY_MS = 20_000
const LEASE_MS = 55_000
const ANNOUNCE_MS = 20_000
export type Session = {
  port: { postMessage: (message: RelayOutput) => void; disconnect: () => void }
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
  targets?: Map<string, Event | null>
  direct: boolean
  receipts: Set<string>
}
type Held = { message: NonNullable<ReturnType<typeof readRoomPacket>>; until: number }
type Seen = { receipt: Event; expires: number; sendUntil: number }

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
        token: nanoid(),
        started: Date.now(),
        targets: this.remote.size ? new Map([...this.remote.keys()].map((key) => [key, null])) : undefined,
        direct: data.direct === true,
        receipts: new Set()
      })
    } else if (data.type === 'receipt' && isId(data.peer) && isId(data.id)) {
      const pending = this.pending.get(session.rtc + ':' + data.id)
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
    if (!pending?.targets?.delete(key) || pending.targets.size) return
    this.pending.delete(pending.origin.rtc + ':' + pending.id)
    this.send(pending.origin, { type: 'delivery', id: pending.id, delivered: true })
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
          if (now - pending.started >= (pending.direct ? 8_000 : 4_000)) {
            this.pending.delete(id)
            this.send(pending.origin, {
              type: 'delivery',
              id: pending.id,
              delivered: pending.receipts.size > 0,
              local: !pending.direct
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
                this.topic,
                advertise(this.topic, this.secret)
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
