import type { Event } from 'nostr-tools/pure'
import { MAX_FRAME_LENGTH } from './envelope'

export const RELAYS = ['wss://nos.lol', 'wss://nostr.oxtr.dev', 'wss://relay.ditto.pub'] as const
export type RelayUrl = (typeof RELAYS)[number]
export type RelayStatus = 'connecting' | 'subscribed' | 'unavailable' | 'offline'
type Filter = { kinds: number[]; limit: number; since?: number; '#p'?: string[]; '#t'?: string[]; '#g'?: string[] }
type Subscription = { filter: Filter; receive: (event: Event) => void }

export class RelayTransport {
  private socket?: WebSocket
  private retry?: ReturnType<typeof setTimeout>
  private deadline?: ReturnType<typeof setTimeout>
  private attempts = 0
  private stopped = false
  private ready = false
  private rateStarted = 0
  private frames = 0
  private pausedUntil = 0
  private readonly subscriptions = new Map<string, Subscription>()
  private readonly published = new Set<string>()

  constructor(
    readonly url: string,
    private readonly status: (state: RelayStatus) => void,
    private readonly accepted: (id: string) => void = () => {}
  ) {
    globalThis.addEventListener('online', this.connect)
    globalThis.addEventListener('offline', this.offline)
    this.connect()
  }

  subscribe(id: string, filter: Filter, receive: Subscription['receive']) {
    this.subscriptions.set(id, { filter, receive })
    this.request(id, filter)
    return () => {
      this.subscriptions.delete(id)
      if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(['CLOSE', id]))
    }
  }

  private request(id: string, filter: Filter) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(['REQ', id, filter]))
  }

  publish(event: Event) {
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN || this.published.has(event.id)) return
    if (this.socket.bufferedAmount > 64 * 1024 || Date.now() < this.pausedUntil) return
    this.socket.send(JSON.stringify(['EVENT', event]))
    this.published.add(event.id)
    if (this.published.size > 512) this.published.delete(this.published.values().next().value!)
  }

  close() {
    this.stopped = true
    globalThis.removeEventListener('online', this.connect)
    globalThis.removeEventListener('offline', this.offline)
    this.disconnect()
  }

  private disconnect() {
    clearTimeout(this.deadline)
    clearTimeout(this.retry)
    this.retry = undefined
    this.ready = false
    this.published.clear()
    const socket = this.socket
    this.socket = undefined
    if (socket) socket.close()
  }

  private offline = () => {
    this.disconnect()
    this.status('offline')
  }

  private connect = () => {
    if (this.stopped || this.socket) return
    this.disconnect()
    if (!navigator.onLine) {
      this.status('offline')
      return
    }
    this.status('connecting')
    const socket = new WebSocket(this.url)
    this.socket = socket
    this.deadline = setTimeout(() => this.failed(socket), 8000)
    socket.addEventListener('open', () => {
      if (socket !== this.socket) return
      for (const [id, subscription] of this.subscriptions) this.request(id, subscription.filter)
    })
    socket.addEventListener('error', () => this.failed(socket))
    socket.addEventListener('close', () => this.failed(socket))
    socket.addEventListener('message', ({ data }) => {
      if (socket !== this.socket || typeof data !== 'string' || data.length > MAX_FRAME_LENGTH) return
      const now = Date.now()
      if (now - this.rateStarted > 10_000) {
        this.rateStarted = now
        this.frames = 0
      }
      if (++this.frames > 90) {
        this.failed(socket)
        return
      }

      try {
        const frame = JSON.parse(data)
        if (!Array.isArray(frame)) return
        const [kind, id, value, detail] = frame
        const subscription = this.subscriptions.get(id)
        if (kind === 'EOSE' && subscription) {
          clearTimeout(this.deadline)
          this.attempts = 0
          this.ready = true
          this.status('subscribed')
        } else if (kind === 'EVENT' && subscription) {
          subscription.receive(value)
        } else if (kind === 'OK' && this.published.has(id)) {
          if (value === true) this.accepted(id)
          else if (value === false && typeof detail === 'string' && detail.startsWith('rate-limited:')) {
            this.published.delete(id)
            this.pausedUntil = Date.now() + 3500 + Math.random() * 1500
          }
        } else if (kind === 'CLOSED' && subscription) {
          this.failed(socket)
        }
      } catch {
        // A relay can send arbitrary frames. Ignore invalid JSON and unsupported requests.
      }
    })
  }

  private failed(socket: WebSocket) {
    if (this.socket !== socket) return
    this.disconnect()
    this.status('unavailable')
    // Auth challenges are never answered with the user's key.
    const delay = Math.min(60_000, 2000 * 2 ** this.attempts++) + Math.random() * 1000
    this.retry = setTimeout(this.connect, delay)
  }
}
