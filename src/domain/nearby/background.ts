import { browser, type Browser } from 'wxt/browser'
import { getPublicKey, type Event } from 'nostr-tools/pure'
import { RelayTransport, type RelayStatus } from '../decentralized/RelayTransport'
import { openIdentity } from '../unified/background'
import { seconds } from '../unified/protocol'
import { displayName, MAX_TEXT, NEARBY_CHAT, NEARBY_PRESENCE, readNearby, signNearby } from './adapter'
import { NEARBY_HISTORY_LIMIT, NEARBY_PORT, type NearbyInput, type NearbyMessage, type NearbyOutput } from './channel'
import { selectNearbyRelays, type RelayDirectory } from './directory'
import { isRegion } from './region'
import { installNearbyFrameAccess } from './frameAccess'
import { installNearbyLocation } from './location-background'
import { installNearbyActivity } from './activity-background'

type Port = Browser.runtime.Port
type Pending = { event: Event; expires: number }
type Transcript = { region: string; messages: NearbyMessage[] }
const TRANSCRIPTS_KEY = 'nearby:session-transcripts-v1'
const MAX_TRANSCRIPTS = 4

class NearbyRoom {
  readonly ports = new Set<Port>()
  private readonly key: string
  private readonly connections = new Map<string, RelayStatus>()
  private readonly relays: RelayTransport[]
  private readonly unsubscribe: (() => void)[] = []
  private readonly seen = new Map<string, number>()
  private readonly active = new Map<string, number>()
  private readonly authors = new Map<string, { end: number; count: number }>()
  private readonly pending = new Map<string, Pending>()
  private readonly timer: ReturnType<typeof setInterval>
  private lastPresence = 0
  private nextPublish = 0

  constructor(
    readonly region: string,
    private readonly secret: Uint8Array,
    urls: string[],
    private readonly transcript: NearbyMessage[]
  ) {
    this.key = getPublicKey(secret)
    this.relays = urls.map(
      (url) =>
        new RelayTransport(
          url,
          (state) => {
            this.connections.set(url, state)
            this.status()
          },
          this.accepted
        )
    )
    for (const relay of this.relays) {
      this.unsubscribe.push(
        relay.subscribe(
          'bitchat-nearby',
          {
            kinds: [NEARBY_CHAT, NEARBY_PRESENCE],
            '#g': [region],
            limit: 0
          },
          this.receive
        )
      )
    }
    this.timer = setInterval(this.tick, 1500)
  }

  add(port: Port) {
    this.ports.add(port)
    if (this.transcript.length) {
      port.postMessage({ type: 'history', messages: this.transcript } satisfies NearbyOutput)
    }
    this.status()
  }

  close() {
    clearInterval(this.timer)
    this.unsubscribe.forEach((close) => close())
    this.relays.forEach((relay) => relay.close())
    this.secret.fill(0)
    this.pending.clear()
    return this.transcript.map(
      (message): NearbyMessage =>
        message.publication === 'Publishing' ? { ...message, publication: 'Publish unconfirmed' } : message
    )
  }

  publish(port: Port, input: Extract<NearbyInput, { type: 'publish' }>) {
    if (
      typeof input.text !== 'string' ||
      input.text.length > MAX_TEXT ||
      typeof input.name !== 'string' ||
      input.name.length > 32 ||
      typeof input.manual !== 'boolean'
    )
      return
    const text = input.text.trim()
    if (!text) return
    const now = Date.now()
    if (now < this.nextPublish || this.pending.size >= 4 || !this.connected) {
      port.postMessage({
        type: 'error',
        text: !this.connected
          ? 'Connection unavailable. Try again when connected.'
          : 'Wait a moment before posting again.'
      } satisfies NearbyOutput)
      return
    }
    this.nextPublish = now + 1200
    const event = signNearby(this.region, this.secret, seconds(), {
      text,
      name: displayName(input.name),
      manual: input.manual
    })
    this.pending.set(event.id, { event, expires: now + 12_000 })
    this.seen.set(event.id, now + 180_000)
    this.broadcast(
      {
        type: 'message',
        message: {
          id: event.id,
          author: this.key,
          name: displayName(input.name) || 'Guest',
          text,
          time: event.created_at * 1000,
          own: true,
          publication: 'Publishing'
        }
      },
      port
    )
    this.relays.forEach((relay) => relay.publish(event))
  }

  private get connected() {
    return [...this.connections.values()].filter((state) => state === 'subscribed').length
  }

  private status() {
    this.broadcast({
      type: 'status',
      connected: this.connected,
      observed: this.active.size,
      offline: !navigator.onLine,
      unavailable: this.connections.size > 0 && [...this.connections.values()].every((state) => state === 'unavailable')
    })
  }

  private broadcast(message: NearbyOutput, publisher?: Port) {
    if (message.type === 'message') {
      this.transcript.push(message.message)
      if (this.transcript.length > NEARBY_HISTORY_LIMIT) this.transcript.shift()
    } else if (message.type === 'publication') {
      const index = this.transcript.findIndex(({ id }) => id === message.id)
      const previous = this.transcript[index]
      if (previous) this.transcript[index] = { ...previous, publication: message.state }
    }
    for (const port of this.ports) {
      try {
        port.postMessage(port === publisher && message.type === 'message' ? { ...message, submitted: true } : message)
      } catch {
        // The disconnect handler releases the room when the last tab leaves.
      }
    }
  }

  private accepted = (id: string) => {
    if (this.pending.delete(id)) this.broadcast({ type: 'publication', id, state: 'Published' })
  }

  private receive = (event: Event) => {
    if (this.seen.has(event?.id) && !this.pending.has(event?.id)) return
    const item = readNearby(event, this.region, seconds())
    if (!item) return
    if (item.author === this.key) {
      this.accepted(item.id)
      return
    }
    if (this.seen.has(item.id) || this.seen.size >= 720 || this.transcript.some(({ id }) => id === item.id)) return
    const now = Date.now()
    let author = this.authors.get(item.author)
    if (!author || author.end <= now) {
      if (!author && this.authors.size >= 128) return
      author = { end: now + 10_000, count: 0 }
      this.authors.set(item.author, author)
    }
    if (++author.count > 5) {
      this.seen.set(item.id, now + 180_000)
      return
    }
    this.seen.set(item.id, now + 180_000)
    const observed = this.active.size
    if (this.active.has(item.author) || observed < 128) {
      const expiry = item.time + 150_000
      this.active.set(item.author, Math.max(this.active.get(item.author) ?? 0, expiry))
    }
    if (this.active.size !== observed) this.status()
    if (!item.presence) {
      const { id, author, name, text, time } = item
      this.broadcast({ type: 'message', message: { id, author, name, text, time, own: false } })
    }
  }

  private tick = () => {
    const now = Date.now()
    const observed = this.active.size
    for (const [id, expires] of this.active) if (expires <= now) this.active.delete(id)
    for (const [id, expires] of this.seen) if (expires <= now) this.seen.delete(id)
    for (const [id, author] of this.authors) if (author.end <= now) this.authors.delete(id)
    if (this.active.size !== observed) this.status()
    for (const [id, item] of this.pending) {
      if (item.expires <= now) {
        this.pending.delete(id)
        this.broadcast({ type: 'publication', id, state: 'Publish unconfirmed' })
      } else {
        this.relays.forEach((relay) => relay.publish(item.event))
      }
    }
    // Nearby presence is observable as a public geographic event only while joined.
    if (this.connected && now >= this.lastPresence + 60_000) {
      this.lastPresence = now
      const presence = signNearby(this.region, this.secret, seconds())
      this.relays.forEach((relay) => relay.publish(presence))
    }
  }
}

export function installNearby() {
  const authorize = installNearbyFrameAccess()
  let room: NearbyRoom | undefined
  let waiting = false
  let directory: RelayDirectory | undefined
  let transcripts: Promise<Transcript[]> | undefined

  function readTranscripts() {
    transcripts ??= browser.storage.session
      .get(TRANSCRIPTS_KEY)
      .then((values) => (values[TRANSCRIPTS_KEY] as Transcript[] | undefined) ?? [])
      .catch(() => [])
    return transcripts
  }

  function saveTranscript(region: string, messages: NearbyMessage[]) {
    if (!messages.length) return
    transcripts = readTranscripts().then(async (previous) => {
      const next = [{ region, messages }, ...previous.filter((entry) => entry.region !== region)].slice(
        0,
        MAX_TRANSCRIPTS
      )
      await browser.storage.session.set({ [TRANSCRIPTS_KEY]: next }).catch(() => {})
      return next
    })
  }

  async function loadDirectory() {
    if (directory) return directory
    const response = await fetch(browser.runtime.getURL('/nearby-relays.json'))
    if (!response.ok) throw new Error('Nearby directory unavailable')
    directory = (await response.json()) as RelayDirectory
    return directory
  }
  installNearbyActivity(authorize, loadDirectory)
  installNearbyLocation(authorize)

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== NEARBY_PORT) return
    let closed = false
    let joining = false
    let attached: NearbyRoom | undefined

    port.onDisconnect.addListener(() => {
      closed = true
      attached?.ports.delete(port)
      if (attached && !attached.ports.size && room === attached) {
        saveTranscript(room.region, room.close())
        room = undefined
      }
    })
    port.onMessage.addListener(async (input: NearbyInput) => {
      if (closed || !input || typeof input !== 'object') return
      if (attached && input.type === 'publish') attached.publish(port, input)
      if (joining || attached || input.type !== 'join' || !isRegion(input.region)) return
      joining = true
      const allowed = await authorize(port.sender, input.frameToken).catch(() => false)
      if (closed) return
      if (!allowed) {
        port.postMessage({
          type: 'error',
          text: 'Nearby access expired. Reopen the Nearby tab.',
          terminal: true
        } satisfies NearbyOutput)
        return
      }
      if (waiting || (room && (room.region !== input.region || room.ports.size >= 8))) {
        port.postMessage({
          type: 'error',
          text: 'Nearby is already active in another tab. Leave that room to switch regions.',
          terminal: true
        } satisfies NearbyOutput)
        return
      }
      if (!room) {
        waiting = true
        try {
          const urls = selectNearbyRelays(input.region, await loadDirectory())
          if (!urls.length) throw new Error('Nearby directory is empty')
          const transcript = (await readTranscripts()).find((entry) => entry.region === input.region)
          if (closed) return
          const secret = await openIdentity('bitchat-nearby:' + input.region)
          if (closed) {
            secret.fill(0)
            return
          }
          room = new NearbyRoom(input.region, secret, urls, [...(transcript?.messages ?? [])])
        } catch {
          if (!closed)
            port.postMessage({
              type: 'error',
              text: 'Nearby could not start. Leave and try again.',
              terminal: true
            } satisfies NearbyOutput)
          return
        } finally {
          waiting = false
        }
      }
      attached = room
      attached.add(port)
    })
  })
}
