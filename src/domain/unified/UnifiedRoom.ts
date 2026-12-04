import { EventEmitter } from 'eventemitter3'
import { nanoid } from 'nanoid'
import { browser } from 'wxt/browser'
import type { Browser } from 'wxt/browser'
import type { RoomId } from '@/utils/roomRouting'
import type { RoomTransport, RoomStatus, DeliveryUpdate, Delivery } from '../impls/RoomTransport'
import { consentKey, isId, relayAvatar, ROOM_RELAY_PORT, validBody, type RelayInput, type RelayOutput } from './channel'
import { recordNetworkEvent } from '../impls/networkDiagnostics'
import { ARTICO_SIGNALING_URL } from '../impls/SocketSignaling'

type Packet = {
  type: string
  id: string
  peerId?: string
  userId: string
  username: string
  userAvatar: string
  sendTime: number
}
type Peer = { name: string; avatar?: string; rtc?: string }
type Events<T> = {
  message: (message: T) => void
  ready: (room: string) => void
  status: (status: RoomStatus) => void
  leave: (id: string) => void
  delivery: (update: DeliveryUpdate) => void
}
type Project<T> = (text: { id: string; key: string; name: string; avatar?: string; body?: string }) => T
type Pending<T> = {
  message: T
  timer: ReturnType<typeof setTimeout>
  tried: Set<string>
  directTargets?: Set<string>
  receipts: Set<string>
  relay?: Extract<RelayInput, { type: 'send' }>
  forwarded: boolean
  acknowledged?: true
}

const MAX_PENDING = 8
const DELIVERY_WINDOW_MS = 30_000

export class UnifiedRoom<T extends Packet> {
  private readonly events = new EventEmitter<Events<T>>()
  private current?: RoomId
  private port?: Browser.runtime.Port
  private portReady = false
  private relayAuthorization: 'off' | 'checking' | 'allowed' = 'off'
  private connectedRelays = 0
  private relayFailure?: string
  private counts = { queued: 0, acknowledged: 0, unconfirmed: 0, directReceipts: 0, relayConfirmed: 0 }
  private removeConsentListener?: () => void
  private retry?: ReturnType<typeof setTimeout>
  private portDeadline?: ReturnType<typeof setTimeout>
  private attempts = 0
  private readonly peers = new Map<string, Peer>()
  private readonly rtcPeers = new Set<string>()
  private readonly rtcBindings = new Map<string, string>()
  private readonly challenges = new Map<string, { nonce: string; timer: ReturnType<typeof setTimeout> }>()
  private readonly lastChallenge = new Map<string, number>()
  private readonly pending = new Map<string, Pending<T>>()
  private readonly seen = new Map<string, { id: string; uid?: string; rtc?: string; key?: string }[]>()
  private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>()
  private rtcStatus: RoomStatus = 'offline'

  constructor(
    readonly direct: RoomTransport<T>,
    private readonly roomId: () => string,
    private readonly project: Project<T>
  ) {
    direct.onStatus((status) => {
      this.rtcStatus = status
      this.events.emit('status', this.status)
    })
    direct.onReady((room) => this.events.emit('ready', room))
    direct.onLeaveRoom((rtc) => {
      this.rtcPeers.delete(rtc)
      this.write({ type: 'unbind', peer: rtc })
      this.cancelChallenge(rtc)
      for (const [key, peer] of this.rtcBindings) if (peer === rtc) this.rtcBindings.delete(key)
      this.lastChallenge.delete(rtc)
      for (const pending of this.pending.values()) pending.tried.delete(rtc)
      for (const [key, peer] of this.peers) {
        if (peer.rtc !== rtc) continue
        peer.rtc = undefined
        this.announce(key, peer)
      }
      this.events.emit('leave', rtc)
    })
    direct.onMessage((message) => {
      if (message.type === 'SyncUser' && message.peerId) {
        this.rtcPeers.add(message.peerId)
        this.challenge(message.peerId)
        queueMicrotask(() => {
          for (const pending of this.pending.values()) this.tryDirect(pending)
        })
      }
      if (message.type !== 'Text' && message.type !== 'GlobalText') this.events.emit('message', message)
      else
        this.incoming(message.id, { uid: message.userId, rtc: message.peerId }, (id) =>
          this.events.emit('message', id === message.id ? message : { ...message, id })
        )
    })
    direct.onDelivery((result) => this.events.emit('delivery', result))
    direct.onDirectReceipt((id, peer) => this.directReceipt(id, peer))
    direct.onControl((value, peer) => this.control(value, peer))
  }

  private get status() {
    return this.peers.size ? 'peer-ready' : this.rtcStatus
  }

  diagnostics = async (includeConnections: boolean) => {
    const { endpoint, ...direct } = await this.direct.diagnostics(includeConnections)
    return {
      ...direct,
      endpoint: endpoint === ARTICO_SIGNALING_URL ? endpoint : 'Custom endpoint',
      relayAuthorization: this.relayAuthorization,
      connectedRelays: this.connectedRelays,
      relayPeers: [...this.peers.values()].filter((peer) => !peer.rtc).length,
      activeTransport: this.direct.confirmedPeers.length
        ? this.connectedRelays && [...this.peers.values()].some((peer) => !peer.rtc)
          ? 'WebRTC and Nostr'
          : 'WebRTC'
        : this.connectedRelays && this.peers.size
          ? 'Nostr'
          : 'Waiting for peers',
      delivery: { ...this.counts, pending: this.pending.size },
      lastFailure: this.relayFailure ?? direct.lastFailure
    }
  }

  setRelayRoom = (id?: RoomId) => {
    if (id === this.current) return
    this.removeConsentListener?.()
    this.removeConsentListener = undefined
    this.attempts = 0
    this.current = id
    this.setRelayAuthorization('off')
    if (!id) return
    this.relayAuthorization = 'checking'
    const key = consentKey(id)
    let receivedChange = false
    let active = true
    const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== 'local' || !changes[key]) return
      receivedChange = true
      this.setRelayAuthorization(changes[key].newValue === true ? 'allowed' : 'off')
    }
    const resolveConsent = (allowed: boolean) => {
      if (active && !receivedChange) this.setRelayAuthorization(allowed ? 'allowed' : 'off')
    }
    browser.storage.onChanged.addListener(onChanged)
    this.removeConsentListener = () => {
      active = false
      browser.storage.onChanged.removeListener(onChanged)
    }
    void browser.storage.local.get(key).then(
      (saved) => resolveConsent(saved[key] === true),
      () => resolveConsent(false)
    )
  }

  reset = () => {
    for (const [id, pending] of this.pending) this.finish(id, pending.receipts.size ? 'acknowledged' : 'unconfirmed')
    this.setRelayRoom()
    for (const timer of this.waiting.values()) clearTimeout(timer)
    this.waiting.clear()
    this.seen.clear()
    this.rtcPeers.clear()
    this.relayFailure = undefined
    this.counts = { queued: 0, acknowledged: 0, unconfirmed: 0, directReceipts: 0, relayConfirmed: 0 }
  }

  sendMessage = (message: T, target?: string | string[], confirm = false, allowRelay = true): Delivery => {
    if (!confirm || target || (message.type !== 'Text' && message.type !== 'GlobalText'))
      return this.direct.sendMessage(message, target, confirm)
    if (this.pending.has(message.id)) return 'sending'

    const body = 'body' in message ? message.body : undefined
    const relay =
      allowRelay && this.relayAuthorization !== 'off' && validBody(body)
        ? ({
            type: 'send',
            id: message.id,
            body,
            name: message.username,
            avatar: relayAvatar(message.userAvatar),
            token: nanoid()
          } as const)
        : undefined
    const knownPeers = this.direct.discoveredPeers
    if (!relay && !knownPeers.length && !this.direct.awaitingDiscovery && !this.direct.confirmedPeers.length) {
      return this.direct.sendMessage(message, target, confirm)
    }
    if (this.pending.size >= MAX_PENDING) {
      return this.direct.confirmedPeers.length ? this.direct.sendMessage(message, undefined, true) : 'unconfirmed'
    }
    const pending: Pending<T> = {
      message,
      relay,
      tried: new Set(),
      directTargets: knownPeers.length ? new Set(knownPeers) : undefined,
      receipts: new Set(),
      forwarded: false,
      timer: setTimeout(
        () => this.finish(message.id, pending.receipts.size ? 'acknowledged' : 'unconfirmed'),
        DELIVERY_WINDOW_MS
      )
    }
    this.pending.set(message.id, pending)
    this.counts.queued++
    recordNetworkEvent('delivery-queued')
    this.deliverMessage(message.id, { uid: message.userId, rtc: this.direct.peerId }, () => {})
    this.tryDirect(pending)
    this.forward(pending)
    return 'sending'
  }

  private tryDirect(pending: Pending<T>) {
    const confirmed = this.direct.confirmedPeers
    if (!confirmed.length) return
    pending.directTargets ??= new Set([...this.direct.discoveredPeers, ...confirmed])
    const peers = confirmed.filter(
      (peer) => pending.directTargets?.has(peer) && !pending.tried.has(peer) && !pending.receipts.has(peer)
    )
    if (!peers.length) return
    const result = this.direct.sendMessage(pending.message, peers, true, true)
    if (result === 'sending') peers.forEach((peer) => pending.tried.add(peer))
    else if (result === 'unconfirmed' && !pending.relay)
      queueMicrotask(() => this.finish(pending.message.id, 'unconfirmed'))
  }

  private directReceipt(id: string, peer: string) {
    const pending = this.pending.get(id)
    if (!pending) return
    if (!pending.receipts.has(peer)) this.counts.directReceipts++
    pending.receipts.add(peer)
    if (!pending.relay) {
      this.finish(id, 'acknowledged')
      return
    }
    if (pending.forwarded) this.write({ type: 'receipt', id, peer })
    this.acknowledge(id, pending)
  }

  private forward(pending: Pending<T>) {
    if (!pending.relay || pending.forwarded || !this.portReady) return
    const { id } = pending.message
    pending.forwarded = this.write(pending.relay)
    if (pending.forwarded) for (const peer of pending.receipts) this.write({ type: 'receipt', id, peer })
  }

  private finish(id: string, state: Delivery) {
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (pending.forwarded) this.write({ type: 'cancel', id })
    if (state === 'acknowledged') {
      this.acknowledge(id, pending)
      return
    }
    if (pending.acknowledged) return
    this.counts.unconfirmed++
    recordNetworkEvent('delivery-unconfirmed')
    this.events.emit('delivery', { id, state })
  }

  private acknowledge(id: string, pending: Pending<T>) {
    if (pending.acknowledged) return
    pending.acknowledged = true
    this.counts.acknowledged++
    recordNetworkEvent('delivery-acknowledged')
    this.events.emit('delivery', { id, state: 'acknowledged' })
  }

  private setRelayAuthorization(state: 'off' | 'allowed') {
    this.relayAuthorization = state
    if (state === 'allowed') {
      if (this.current && !this.port && !this.retry) this.open(this.current)
      return
    }
    this.clearPort()
    for (const [id, pending] of this.pending) {
      pending.relay = undefined
      if (pending.receipts.size) this.finish(id, 'acknowledged')
    }
  }

  onStatus = (callback: Events<T>['status']) => {
    callback(this.status)
    this.events.on('status', callback)
    return () => {
      this.events.off('status', callback)
    }
  }
  onReady = (callback: Events<T>['ready']) => {
    if (this.peers.size) callback(this.roomId())
    this.events.on('ready', callback)
    return () => {
      this.events.off('ready', callback)
    }
  }
  onMessage = (callback: Events<T>['message']) => {
    this.events.on('message', callback)
    return () => {
      this.events.off('message', callback)
    }
  }
  onDelivery = (callback: Events<T>['delivery']) => {
    this.events.on('delivery', callback)
    return () => {
      this.events.off('delivery', callback)
    }
  }
  onLeaveRoom = (callback: Events<T>['leave']) => {
    this.events.on('leave', callback)
    return () => {
      this.events.off('leave', callback)
    }
  }

  private open(id: RoomId) {
    try {
      const port = browser.runtime.connect({ name: ROOM_RELAY_PORT })
      this.port = port
      port.onMessage.addListener((data: RelayOutput) => {
        if (this.port !== port) return
        this.receive(data)
      })
      port.onDisconnect.addListener(() => {
        if (this.port === port) this.reconnect(id)
      })
      this.portDeadline = setTimeout(() => this.reconnect(id), 8_000)
      if (!this.write({ type: 'join', room: id, rtc: this.direct.peerId })) this.reconnect(id)
    } catch {
      this.reconnect(id)
    }
  }

  private reconnect(id: RoomId) {
    this.relayFailure = 'Relay session disconnected'
    this.clearPort()
    if (this.current !== id || this.relayAuthorization !== 'allowed') return
    const delay = Math.min(30_000, 500 * 2 ** Math.min(this.attempts++, 6))
    this.retry = setTimeout(() => {
      this.retry = undefined
      this.open(id)
    }, delay)
  }

  private clearPort() {
    clearTimeout(this.retry)
    clearTimeout(this.portDeadline)
    this.retry = undefined
    const port = this.port
    this.port = undefined
    this.portReady = false
    this.connectedRelays = 0
    port?.disconnect()
    for (const [key, peer] of this.peers) if (!peer.rtc) this.events.emit('leave', key)
    this.peers.clear()
    for (const rtc of this.challenges.keys()) this.cancelChallenge(rtc)
    this.rtcBindings.clear()
    this.lastChallenge.clear()
    for (const pending of this.pending.values()) pending.forwarded = false
    this.events.emit('status', this.status)
  }

  private write(data: RelayInput) {
    try {
      if (!this.port) return false
      this.port.postMessage(data)
      return true
    } catch {
      return false
    }
  }

  private cancelChallenge(peer: string) {
    const challenge = this.challenges.get(peer)
    if (challenge) clearTimeout(challenge.timer)
    this.challenges.delete(peer)
  }

  private challenge(peer: string, attempt = 0) {
    if (
      !this.portReady ||
      !this.rtcPeers.has(peer) ||
      this.challenges.has(peer) ||
      [...this.rtcBindings.values()].includes(peer)
    )
      return
    const nonce = nanoid()
    const timer = setTimeout(
      () => {
        this.challenges.delete(peer)
        if (attempt < 2) this.challenge(peer, attempt + 1)
      },
      2300 + attempt * 900
    )
    this.challenges.set(peer, { nonce, timer })
    this.direct.sendControl({ type: 'challenge', nonce }, peer)
  }

  private control(value: unknown, peer: string) {
    if (!this.port || !value || typeof value !== 'object') return
    const data = value as Extract<RelayOutput, { type: 'proof' }> | { type: 'challenge'; nonce: string }
    if (!isId(data.nonce)) return
    const now = Date.now()
    if (data.type === 'challenge' && now - (this.lastChallenge.get(peer) ?? 0) > 1500) {
      this.lastChallenge.set(peer, now)
      this.write({ type: 'attest', peer, nonce: data.nonce })
    } else if (data.type === 'proof') {
      const expected = this.challenges.get(peer)
      if (expected?.nonce !== data.nonce) return
      this.write({ type: 'verify', peer, nonce: data.nonce, proof: data.proof })
    }
  }

  private announce(key: string, peer: Peer) {
    if (!peer.rtc)
      this.events.emit('message', this.project({ id: nanoid(), key, name: peer.name, avatar: peer.avatar }))
  }

  private incoming(
    id: string,
    author: { uid?: string; rtc?: string; key?: string },
    deliver: (id: string) => void,
    accepted?: () => void
  ) {
    const accept = () => {
      if (this.deliverMessage(id, author, deliver)) accepted?.()
    }
    const matches = this.seen.get(id)
    const mayBeUnbound = author.key
      ? matches?.some((item) => item.rtc && this.challenges.has(item.rtc))
      : author.rtc && this.challenges.has(author.rtc) && matches?.some((item) => item.key)
    if (mayBeUnbound && this.waiting.size < 16) {
      const key = id + ':' + (author.key ?? author.rtc)
      if (!this.waiting.has(key))
        this.waiting.set(
          key,
          setTimeout(() => {
            this.waiting.delete(key)
            accept()
          }, 4000)
        )
    } else accept()
  }

  private deliverMessage(
    id: string,
    author: { uid?: string; rtc?: string; key?: string },
    deliver: (id: string) => void
  ) {
    const previous = this.seen.get(id) ?? []
    const key = author.key ?? [...this.rtcBindings].find(([, rtc]) => rtc === author.rtc)?.[0]
    if (
      previous.some(
        (item) =>
          (item.uid && item.uid === author.uid) ||
          (item.rtc && item.rtc === author.rtc) ||
          (key && (item.key === key || (item.rtc && this.rtcBindings.get(key) === item.rtc)))
      )
    )
      return true
    if (previous.length >= 8) return false
    const visibleId = previous.length ? nanoid() : id
    previous.push({ ...author, key, id: visibleId })
    this.seen.set(id, previous)
    if (this.seen.size > 512) this.seen.delete(this.seen.keys().next().value!)
    deliver(visibleId)
    return true
  }

  private receive(data: RelayOutput) {
    if (data.type === 'availability') {
      if (this.connectedRelays && !data.count) this.relayFailure = 'No public relays subscribed'
      this.connectedRelays = data.count
    } else if (data.type === 'peers') {
      clearTimeout(this.portDeadline)
      this.attempts = 0
      this.portReady = true
      const wasEmpty = !this.peers.size
      for (const [key, peer] of this.peers) {
        if (data.keys.includes(key)) continue
        this.peers.delete(key)
        if (!peer.rtc) this.events.emit('leave', key)
      }
      for (const key of data.keys) {
        if (this.peers.has(key)) continue
        const peer = { name: 'GhostChat peer', rtc: this.rtcBindings.get(key) }
        this.peers.set(key, peer)
        this.announce(key, peer)
      }
      if (this.peers.size) for (const peer of this.rtcPeers) this.challenge(peer)
      if (wasEmpty && this.peers.size) this.events.emit('ready', this.roomId())
      this.events.emit('status', this.status)
      for (const pending of this.pending.values()) this.forward(pending)
    } else if (data.type === 'bound') {
      if (!this.rtcPeers.has(data.peer)) return
      this.cancelChallenge(data.peer)
      this.rtcBindings.set(data.key, data.peer)
      for (const copies of this.seen.values())
        for (const copy of copies) if (copy.rtc === data.peer) copy.key = data.key
      const peer = this.peers.get(data.key)
      if (peer) {
        if (!peer.rtc) this.events.emit('leave', data.key)
        peer.rtc = data.peer
      }
    } else if (data.type === 'proof') {
      if (this.rtcPeers.has(data.peer)) this.direct.sendControl(data, data.peer)
    } else if (data.type === 'text') {
      const peer = this.peers.get(data.key)
      if (!peer) return
      if (peer.name !== data.name || peer.avatar !== data.avatar) {
        peer.name = data.name
        peer.avatar = data.avatar
        this.announce(data.key, peer)
      }
      const port = this.port
      this.incoming(
        data.id,
        { key: data.key },
        (id) => {
          if (this.relayAuthorization === 'allowed') this.events.emit('message', this.project({ ...data, id }))
        },
        () => {
          if (this.port === port) this.write({ type: 'received', id: data.id, key: data.key })
        }
      )
    } else if (data.type === 'delivery') {
      const pending = this.pending.get(data.id)
      if (!pending) return
      if (data.viaRelay) this.counts.relayConfirmed++
      if (data.delivered || pending.receipts.size) this.finish(data.id, 'acknowledged')
      else pending.relay = undefined
    }
  }
}
