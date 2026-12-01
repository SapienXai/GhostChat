import { getPublicKey } from 'nostr-tools/pure'
import type { Event } from 'nostr-tools/pure'
import type { RoomStatus } from '../impls/RoomTransport'
import { MAX_MESSAGE_LENGTH, MAX_MESSAGE_AGE, open, privateRoomId, seal } from './envelope'
import { RelayTransport, type RelayStatus, type RelayUrl } from './RelayTransport'
import { WebRtcTransport } from './WebRtcTransport'

export type Mode = 'hybrid' | 'webrtc' | 'nostr'
export type Path = 'WebRTC' | 'Nostr'
export type Delivery = 'sending' | 'relay-accepted' | 'delivered' | 'unconfirmed'
export type Entry = { id: string; text: string; receivedVia?: Path; delivery?: Delivery; confirmedVia?: Path }
type Pending = { event: Event; created: number; lastDirect?: number }
type Callbacks = {
  onEntry(entry: Entry): void
  onDelivery(id: string, status: Delivery, via?: Path): void
  onRelay(url: RelayUrl, status: RelayStatus): void
  onRtc(status: RoomStatus): void
}
const MAX_PENDING = 8
const DELIVERY_TIMEOUT_MS = 20_000
const FALLBACK_DELAY_MS = 2500

export class PrivateSession {
  static async start(
    secret: Uint8Array,
    peer: string,
    mode: Mode,
    relays: RelayUrl[],
    signal: AbortSignal,
    callbacks: Callbacks
  ) {
    // Derive the same unguessable name at either endpoint and validate the peer's curve point.
    const key = secret.slice()
    try {
      const room = await privateRoomId(key, peer)
      signal.throwIfAborted()
      return new PrivateSession(key, peer, room, mode, relays, callbacks)
    } catch (error) {
      key.fill(0)
      throw error
    }
  }

  private readonly rtc?: WebRtcTransport
  private readonly relays: RelayTransport[]
  private readonly pending = new Map<string, Pending>()
  private readonly received = new Map<string, { receipt: Event; expires: number; relayUntil?: number }>()
  private readonly started = Math.floor(Date.now() / 1000)
  private readonly timer: ReturnType<typeof setInterval>

  private constructor(
    private readonly secret: Uint8Array,
    private readonly peer: string,
    room: string,
    mode: Mode,
    relays: RelayUrl[],
    private readonly callbacks: Callbacks
  ) {
    if (mode !== 'nostr') {
      this.rtc = new WebRtcTransport(room, callbacks.onRtc, (event) => this.receive(event, 'WebRTC'))
    }
    this.relays =
      mode === 'webrtc'
        ? []
        : relays.map((url) => {
            const relay = new RelayTransport(
              url,
              (status) => callbacks.onRelay(url, status),
              (id) => {
                if (this.pending.has(id)) callbacks.onDelivery(id, 'relay-accepted')
              }
            )
            relay.subscribe('ghostchat-pair', { kinds: [1059], '#p': [getPublicKey(secret)], limit: 16 }, (event) =>
              this.receive(event, 'Nostr')
            )
            return relay
          })
    this.timer = setInterval(this.pump, 1000)
  }

  send(text: string) {
    if (!text.trim() || text.length > MAX_MESSAGE_LENGTH || this.pending.size >= MAX_PENDING) return false
    const event = seal({ type: 'message', text }, this.secret, this.peer)
    const now = Date.now()
    this.pending.set(event.id, { event, created: now })
    this.callbacks.onEntry({ id: event.id, text, delivery: 'sending' })
    this.pump()
    return true
  }

  close() {
    clearInterval(this.timer)
    this.rtc?.close()
    this.relays.forEach((relay) => relay.close())
    this.pending.clear()
    this.received.clear()
    this.secret.fill(0)
  }

  private pump = () => {
    const now = Date.now()
    for (const [id, pending] of this.pending) {
      if (now - pending.created >= DELIVERY_TIMEOUT_MS) {
        this.pending.delete(id)
        this.callbacks.onDelivery(id, 'unconfirmed')
        continue
      }
      if ((pending.lastDirect === undefined || now - pending.lastDirect >= 5000) && this.rtc?.send(pending.event)) {
        pending.lastDirect = now
      }
      if (!this.rtc || now - pending.created >= FALLBACK_DELAY_MS) {
        this.relays.forEach((relay) => relay.publish(pending.event))
      }
    }
    for (const [id, item] of this.received) {
      if (now >= item.expires) this.received.delete(id)
      else if (item.relayUntil && now < item.relayUntil) {
        this.relays.forEach((relay) => relay.publish(item.receipt))
      }
    }
  }

  private receive(event: Event, via: Path) {
    const payload = open(event, this.secret, this.peer, this.started)
    if (!payload) return
    if (payload.type === 'receipt') {
      if (this.pending.delete(payload.id)) this.callbacks.onDelivery(payload.id, 'delivered', via)
      return
    }

    let item = this.received.get(event.id)
    if (!item) {
      // Keep every displayed event until its acceptance window expires. Reject bursts at capacity.
      if (this.received.size >= 256) return
      item = {
        receipt: seal({ type: 'receipt', id: event.id }, this.secret, this.peer),
        expires: Date.now() + (MAX_MESSAGE_AGE + 30) * 1000
      }
      this.received.set(event.id, item)
      this.callbacks.onEntry({ id: event.id, text: payload.text, receivedVia: via })
    }
    if (via === 'WebRTC') this.rtc?.send(item.receipt)
    else {
      // Stored events can arrive before EOSE. Keep the receipt eligible while relays finish subscribing.
      item.relayUntil ??= Date.now() + DELIVERY_TIMEOUT_MS
      this.relays.forEach((relay) => relay.publish(item.receipt))
    }
  }
}
