import { EventEmitter } from 'eventemitter3'
import { nanoid } from 'nanoid'
import { browser } from 'wxt/browser'
import type { Browser } from 'wxt/browser'
import type { RoomId } from '@/utils/roomRouting'
import type { RoomTransport, RoomStatus, DeliveryUpdate, Delivery } from '../impls/RoomTransport'
import { isId, relayAvatar, ROOM_RELAY_PORT, validBody, type RelayInput, type RelayOutput } from './channel'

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

export class UnifiedRoom<T extends Packet> {
  private readonly events = new EventEmitter<Events<T>>()
  private current?: RoomId
  private port?: Browser.runtime.Port
  private portReady = false
  private retry?: ReturnType<typeof setTimeout>
  private attempts = 0
  private readonly peers = new Map<string, Peer>()
  private readonly rtcPeers = new Set<string>()
  private readonly rtcBindings = new Map<string, string>()
  private readonly challenges = new Map<string, { nonce: string; timer: ReturnType<typeof setTimeout> }>()
  private readonly lastChallenge = new Map<string, number>()
  private readonly pending = new Set<string>()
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
      }
      if (message.type !== 'Text' && message.type !== 'GlobalText') this.events.emit('message', message)
      else
        this.incoming(message.id, { uid: message.userId, rtc: message.peerId }, (id) =>
          this.events.emit('message', id === message.id ? message : { ...message, id })
        )
    })
    direct.onDelivery((result) => this.events.emit('delivery', result))
    direct.onDirectReceipt((id, peer) => {
      if (this.pending.has(id)) this.write({ type: 'receipt', id, peer })
    })
    direct.onControl((value, peer) => this.control(value, peer))
  }

  private get status() {
    return this.peers.size ? 'peer-ready' : this.rtcStatus
  }

  setRelayRoom = (id?: RoomId) => {
    if (id === this.current) return
    this.clear()
    this.seen.clear()
    this.attempts = 0
    this.current = id
    if (id) this.open(id)
  }

  sendMessage = (message: T, target?: string | string[], confirm = false, allowRelay = true): Delivery => {
    const body = 'body' in message ? message.body : undefined
    if (
      !allowRelay ||
      !confirm ||
      target ||
      !this.portReady ||
      (message.type !== 'Text' && message.type !== 'GlobalText') ||
      !validBody(body)
    ) {
      return this.direct.sendMessage(message, target, confirm)
    }
    if (
      this.pending.size >= 8 ||
      !this.write({
        type: 'send',
        id: message.id,
        body,
        name: message.username,
        avatar: relayAvatar(message.userAvatar),
        direct: this.direct.hasConfirmedPeers
      })
    ) {
      return this.direct.sendMessage(message, target, confirm)
    }
    this.pending.add(message.id)
    this.deliverMessage(message.id, { uid: message.userId, rtc: this.direct.peerId }, () => {})
    this.direct.sendMessage(message, undefined, true, true)
    return 'sending'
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
        this.attempts = 0
        this.receive(data)
      })
      port.onDisconnect.addListener(() => {
        if (this.port !== port || this.current !== id) return
        this.clear()
        this.retry = setTimeout(() => this.open(id), Math.min(30_000, 500 * 2 ** this.attempts++))
      })
      this.write({ type: 'join', room: id, rtc: this.direct.peerId })
    } catch {
      this.retry = setTimeout(() => this.open(id), Math.min(30_000, 500 * 2 ** this.attempts++))
    }
  }

  private clear() {
    clearTimeout(this.retry)
    const port = this.port
    this.port = undefined
    this.portReady = false
    port?.disconnect()
    for (const [key, peer] of this.peers) if (!peer.rtc) this.events.emit('leave', key)
    this.peers.clear()
    for (const rtc of this.challenges.keys()) this.cancelChallenge(rtc)
    this.rtcBindings.clear()
    this.lastChallenge.clear()
    for (const timer of this.waiting.values()) clearTimeout(timer)
    this.waiting.clear()
    for (const id of this.pending) this.events.emit('delivery', { id, state: 'unconfirmed' })
    this.pending.clear()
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

  private incoming(id: string, author: { uid?: string; rtc?: string; key?: string }, deliver: (id: string) => void) {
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
            this.deliverMessage(id, author, deliver)
          }, 2800)
        )
    } else this.deliverMessage(id, author, deliver)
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
      return
    if (previous.length >= 8) return
    const visibleId = previous.length ? nanoid() : id
    previous.push({ ...author, key, id: visibleId })
    this.seen.set(id, previous)
    if (this.seen.size > 512) this.seen.delete(this.seen.keys().next().value!)
    deliver(visibleId)
  }

  private receive(data: RelayOutput) {
    if (data.type === 'peers') {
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
    } else if (data.type === 'bound') {
      if (!this.rtcPeers.has(data.peer)) return
      this.cancelChallenge(data.peer)
      this.rtcBindings.set(data.key, data.peer)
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
      this.incoming(data.id, { key: data.key }, (id) => this.events.emit('message', this.project({ ...data, id })))
    } else if (data.type === 'delivery' && this.pending.delete(data.id)) {
      this.events.emit('delivery', {
        id: data.id,
        state: data.delivered ? 'acknowledged' : data.local ? 'local' : 'unconfirmed'
      })
    }
  }
}
