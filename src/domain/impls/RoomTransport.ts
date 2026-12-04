import { EventEmitter } from 'eventemitter3'
import { nanoid } from 'nanoid'
import type { Room } from '@rtco/client'
import type Peer from './Peer'
import { withinWireLimit } from '../protocol/limits'
import { recordNetworkEvent } from './networkDiagnostics'
import { safePeerAvatar } from '../../utils/sharedSiteInfo'

export type Delivery = 'sending' | 'acknowledged' | 'local' | 'unconfirmed'
export type DeliveryUpdate = { id: string; state: Delivery }
export type Unsubscribe = () => void
export type RoomStatus =
  | 'offline'
  | 'connecting'
  | 'signaling-ready'
  | 'joined'
  | 'handshaking'
  | 'peer-ready'
  | 'reconnecting'
  | 'failed'
type Packet = {
  type: string
  id: string
  userId: string
  username: string
  userAvatar: string
  sendTime: number
  peerId?: string
}

interface Events<T> {
  ready: (roomId: string) => void
  message: (message: T) => void
  join: (peerId: string) => void
  leave: (peerId: string) => void
  error: (error: Error) => void
  delivery: (update: DeliveryUpdate) => void
  directReceipt: (id: string, peer: string) => void
  control: (value: unknown, peer: string) => void
  status: (status: RoomStatus) => void
}

interface Pending {
  targets: Set<string>
  messageId: string
  timer: ReturnType<typeof setTimeout>
  perPeer?: boolean
}

const PROFILE_TIMEOUT_MS = 25_000
const PROFILE_RETRY_MS = [500, 1_500, 4_000]
const DISCOVERY_RETRY_MS = [4_000, 12_000]
const MAX_PENDING = 32
const MAX_RECENT_PACKETS = 2048
const MAX_PEER_PACKETS = 400

export class RoomTransport<T extends Packet> {
  private readonly events = new EventEmitter<Events<T>>()
  private active?: ReturnType<Peer['openRoom']>
  private requested = false
  private status: RoomStatus = 'offline'
  private lastFailure?: string
  private retry?: ReturnType<typeof setTimeout>
  private rediscovery?: ReturnType<typeof setTimeout>
  private attempts = 0
  private discoveryAttempt = 0
  private readonly profileTimers = new Map<string, ReturnType<typeof setTimeout>[]>()
  private readonly profiles = new Map<string, string>()
  private readonly readyPeers = new Set<string>()
  private readonly accepted = new Set<string>()
  private readonly identities = new Map<string, string>()
  private readonly rate = new Map<string, { since: number; packets: number; bytes: number }>()
  private readonly pending = new Map<string, Pending>()

  constructor(
    private readonly peer: Pick<Peer, 'id' | 'url' | 'state' | 'acquire' | 'release' | 'on' | 'off' | 'openRoom'>,
    private readonly currentRoomId: () => string,
    private readonly parse: (value: unknown) => T | null
  ) {}

  get peerId() {
    return this.peer.id
  }

  get confirmedPeers() {
    return [...this.identities.keys()]
  }
  get discoveredPeers() {
    return this.active?.peerIds ?? []
  }
  get awaitingDiscovery() {
    return this.requested && !this.active
  }

  async diagnostics(includeConnections: boolean) {
    const active = this.active
    const connections = includeConnections ? ((await active?.room.connectionDiagnostics()) ?? []) : []
    return {
      endpoint: this.peer.url,
      signaling: this.peer.state,
      roomStatus: this.status,
      discovered: active?.peerIds.length ?? 0,
      connections,
      profileReady: this.identities.size,
      profilePending: this.profileTimers.size,
      lastFailure: this.lastFailure ?? null
    }
  }

  joinRoom = () => {
    if (this.requested) return
    this.requested = true
    this.setStatus(this.online ? 'connecting' : 'offline')
    this.peer.on('connect', this.onSignalingReady)
    globalThis.addEventListener?.('pageshow', this.onPageShow)
    globalThis.document?.addEventListener('visibilitychange', this.onVisibility)
    this.peer.on('disconnect', this.onDisconnect)
    this.peer.on('error', this.onPeerError)
    this.peer.acquire()
    if (this.peer.state === 'ready') this.connect()
  }

  switchRoom() {
    this.accepted.clear()
    this.lastFailure = undefined
    this.cancelRecovery()
    this.attempts = 0
    this.closeRoom()
    if (this.requested && this.peer.state === 'ready') this.connect()
  }

  leaveRoom = () => {
    if (!this.requested) return
    this.requested = false
    this.accepted.clear()
    this.cancelRecovery()
    this.attempts = 0
    this.closeRoom()
    this.setStatus('offline')
    this.peer.off('connect', this.onSignalingReady)
    globalThis.removeEventListener?.('pageshow', this.onPageShow)
    globalThis.document?.removeEventListener('visibilitychange', this.onVisibility)
    this.peer.off('disconnect', this.onDisconnect)
    this.peer.off('error', this.onPeerError)
    this.peer.release()
  }

  onStatus = (callback: Events<T>['status']) => {
    this.events.on('status', callback)
    callback(this.status)
    return () => {
      this.events.off('status', callback)
    }
  }

  private setStatus(status: RoomStatus) {
    if (this.status === status) return
    this.status = status
    this.events.emit('status', status)
  }

  private get online() {
    return globalThis.navigator?.onLine !== false
  }

  private cancelRecovery() {
    clearTimeout(this.retry)
    this.retry = undefined
  }

  private recover() {
    if (!this.requested || this.retry || this.peer.state !== 'ready') return
    if (!this.identities.size) this.setStatus(this.attempts >= 5 ? 'failed' : 'reconnecting')
    const wait = Math.min(30_000, 500 * 2 ** Math.min(6, this.attempts++))
    this.retry = setTimeout(() => {
      this.retry = undefined
      if (this.active) {
        // Re-advertise on Artico without disconnecting the global room or healthy peers.
        recordNetworkEvent('room-reannounce')
        this.active.reannounce?.()
        if (!this.identities.size) this.setStatus(this.readyPeers.size ? 'handshaking' : 'joined')
      } else {
        this.connect()
      }
    }, wait)
  }

  private scheduleDiscovery() {
    this.cancelDiscovery()
    if (!this.active || this.peer.state !== 'ready') return
    const initial = DISCOVERY_RETRY_MS[this.discoveryAttempt]
    if (initial === undefined && this.identities.size) return
    // Artico only notifies existing members, and join has no server acknowledgement.
    this.rediscovery = setTimeout(
      () => {
        this.rediscovery = undefined
        if (initial !== undefined) this.discoveryAttempt++
        if (!this.profileTimers.size && !this.retry && this.peer.state === 'ready') {
          recordNetworkEvent('room-reannounce')
          this.active?.reannounce()
        }
        this.scheduleDiscovery()
      },
      initial === undefined ? 35_000 + Math.random() * 5_000 : initial + Math.random() * 2_000
    )
  }

  private cancelDiscovery() {
    clearTimeout(this.rediscovery)
    this.rediscovery = undefined
  }

  private onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted && !this.identities.size) this.recover()
  }
  private onVisibility = () => {
    if (document.visibilityState === 'visible' && !this.identities.size && !this.rediscovery) this.recover()
  }
  private onSignalingReady = () => {
    if (!this.active) return this.connect()
    // Signaling is independent of established data channels.
    this.active.reannounce()
    this.discoveryAttempt = 0
    this.setStatus(this.identities.size ? 'peer-ready' : this.readyPeers.size ? 'handshaking' : 'joined')
    this.scheduleDiscovery()
  }

  onReady = (callback: Events<T>['ready']) => {
    this.events.on('ready', callback)
    if (this.active) callback(this.active.room.id)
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
  onJoinRoom = (callback: Events<T>['join']) => {
    this.events.on('join', callback)
    return () => {
      this.events.off('join', callback)
    }
  }
  onLeaveRoom = (callback: Events<T>['leave']) => {
    this.events.on('leave', callback)
    return () => {
      this.events.off('leave', callback)
    }
  }
  onError = (callback: Events<T>['error']) => {
    this.events.on('error', callback)
    return () => {
      this.events.off('error', callback)
    }
  }

  onDelivery = (callback: Events<T>['delivery']) => {
    this.events.on('delivery', callback)
    return () => {
      this.events.off('delivery', callback)
    }
  }

  onDirectReceipt = (callback: Events<T>['directReceipt']) => {
    this.events.on('directReceipt', callback)
    return () => this.events.off('directReceipt', callback)
  }

  onControl = (callback: Events<T>['control']) => {
    this.events.on('control', callback)
    return () => this.events.off('control', callback)
  }

  sendControl = (value: unknown, id: string) => {
    const room = this.active?.room
    if (room && this.identities.has(id)) this.sendToPeers(room, JSON.stringify({ roomControl: value }), [id])
  }

  sendMessage = (message: T, target?: string | string[], confirm = false, perPeer = false): Delivery => {
    const parsed = this.parse(message)
    if (!parsed) return 'unconfirmed'
    const room = this.active?.room
    const targets = (target == null ? [...this.readyPeers] : [target].flat()).filter(
      (id) => this.readyPeers.has(id) && (!confirm || this.identities.has(id))
    )
    const packetId = nanoid()
    const wire = JSON.stringify({ packetId, message: parsed })
    if (!withinWireLimit(wire) || (confirm && this.pending.size >= MAX_PENDING)) return 'unconfirmed'
    if (!room || !targets.length) return 'local'
    if (!confirm) {
      if (parsed.type === 'SyncUser') {
        for (const id of targets) if (!this.identities.has(id)) this.profiles.set(id, wire)
      }
      this.sendToPeers(room, wire, targets)
      return 'unconfirmed'
    }

    const retry = (attempt: number) => {
      const pending = this.pending.get(packetId)
      if (!pending) return
      if (attempt === 3 || this.active?.room !== room || !pending.targets.size) {
        this.finish(packetId, 'unconfirmed')
        return
      }
      this.sendToPeers(room, wire, [...pending.targets])
      pending.timer = setTimeout(() => retry(attempt + 1), 1000 * 2 ** attempt)
    }
    this.pending.set(packetId, {
      targets: new Set(targets),
      messageId: message.id,
      perPeer,
      timer: setTimeout(() => retry(1), 900)
    })
    this.sendToPeers(room, wire, targets)
    return 'sending'
  }

  private sendToPeers(room: Room, wire: string, targets: string[]) {
    for (const target of targets) {
      try {
        room.send(wire, target)
      } catch {
        // Other peers can still accept this packet. Text delivery waits for their acknowledgement.
      }
    }
  }

  private connect = () => {
    if (this.active || !this.requested || this.peer.state !== 'ready') return
    this.setStatus('signaling-ready')
    try {
      this.active = this.peer.openRoom(this.currentRoomId(), () => {
        this.lastFailure = 'WebRTC negotiation timed out'
        this.recover()
      })
    } catch {
      this.lastFailure = 'Could not open the WebRTC room'
      this.events.emit('error', new Error('Could not join chat room'))
      this.recover()
      return
    }
    const { room } = this.active
    room.on('message', (raw, sender) => {
      if (this.active?.room === room) this.receive(room, raw, sender)
    })
    room.on('join', (id) => {
      if (this.active?.room !== room) return
      if (this.readyPeers.has(id)) return
      this.readyPeers.add(id)
      if (!this.identities.size) this.setStatus('handshaking')
      recordNetworkEvent('channel-open')
      this.profileTimers.set(id, [
        setTimeout(() => {
          if (this.active?.room !== room || this.identities.has(id)) return
          this.lastFailure = 'Peer profile handshake timed out'
          recordNetworkEvent('profile-timeout')
          this.removePeer(id)
          room.closePeer(id)
          this.recover()
        }, PROFILE_TIMEOUT_MS),
        ...PROFILE_RETRY_MS.map((delay) =>
          setTimeout(() => {
            const profile = this.profiles.get(id)
            if (profile && this.active?.room === room) this.sendToPeers(room, profile, [id])
          }, delay)
        )
      ])
      this.events.emit('join', id)
    })
    room.on('leave', (id) => {
      if (this.active?.room !== room) return
      if (this.identities.has(id)) this.lastFailure = 'WebRTC data channel closed'
      this.removePeer(id)
      this.recover()
      if (!this.identities.size) this.scheduleDiscovery()
    })
    room.on('close', () => {
      if (this.active?.room !== room) return
      this.closeRoom()
      this.recover()
    })
    recordNetworkEvent('room-joined')
    this.discoveryAttempt = 0
    this.setStatus('joined')
    this.events.emit('ready', room.id)
    this.scheduleDiscovery()
  }

  private receive(room: Room, raw: string, sender: string) {
    if (
      !this.readyPeers.has(sender) ||
      typeof raw !== 'string' ||
      !this.allow(sender, raw.length) ||
      !withinWireLimit(raw)
    )
      return
    try {
      const envelope = JSON.parse(raw)
      if (!envelope || typeof envelope !== 'object') return
      if ('roomControl' in envelope) {
        if (raw.length <= 3000 && this.identities.has(sender)) this.events.emit('control', envelope.roomControl, sender)
        return
      }
      if (typeof envelope.ack === 'string') {
        const pending = this.pending.get(envelope.ack)
        if (!this.identities.has(sender) || !pending?.targets.has(sender)) return
        if (!pending.perPeer) this.finish(envelope.ack, 'acknowledged')
        else {
          pending.targets.delete(sender)
          this.events.emit('directReceipt', pending.messageId, sender)
          if (!pending.targets.size) this.finish(envelope.ack, 'acknowledged')
        }
        return
      }
      if (typeof envelope.packetId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(envelope.packetId)) return
      const message = this.parse(envelope.message)
      if (!message || Date.now() - message.sendTime > 15 * 60_000 || !this.acceptIdentity(message, sender)) return

      const operation = 'operationId' in message ? message.operationId : undefined
      const key =
        typeof operation === 'string' ? `${sender}:reaction:${operation}` : `${sender}:packet:${envelope.packetId}`
      if (!this.accepted.has(key)) {
        this.events.emit('message', message)
        this.accepted.add(key)
        if (this.accepted.size > MAX_RECENT_PACKETS) this.accepted.delete(this.accepted.values().next().value!)
      }
      if (this.online) this.setStatus('peer-ready')
      if (message.type === 'Text' || message.type === 'GlobalText') {
        this.sendToPeers(room, JSON.stringify({ ack: envelope.packetId }), [sender])
      }
    } catch {
      // Invalid or oversized network data is discarded without mutating UI connection status.
    }
  }

  private acceptIdentity(message: T, sender: string) {
    if (message.peerId && message.peerId !== sender) return false
    const identity = this.identities.get(sender)
    if (identity === undefined) {
      if (message.type !== 'SyncUser') return false
      this.identities.set(sender, message.userId)
      const profile = this.profiles.get(sender)
      if (profile && this.active) this.sendToPeers(this.active.room, profile, [sender])
      this.clearProfileTimer(sender)
      recordNetworkEvent('profile-ready')
      this.cancelRecovery()
      this.attempts = 0
    } else if (identity !== message.userId) return false
    message.userAvatar = safePeerAvatar(message.userAvatar)
    return true
  }

  private allow(sender: string, size: number) {
    const now = Date.now()
    let bucket = this.rate.get(sender)
    if (!bucket || now - bucket.since > 10_000) {
      bucket = { since: now, packets: 0, bytes: 0 }
      this.rate.set(sender, bucket)
    }
    bucket.packets += 1
    bucket.bytes += size
    return bucket.packets <= MAX_PEER_PACKETS && bucket.bytes <= 4 * 1024 * 1024
  }

  private finish(packetId: string, result: Delivery) {
    const pending = this.pending.get(packetId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(packetId)
    if (pending.perPeer) return
    recordNetworkEvent(result === 'acknowledged' ? 'delivery-acknowledged' : 'delivery-unconfirmed')
    this.events.emit('delivery', { id: pending.messageId, state: result })
  }

  private clearProfileTimer(id: string) {
    this.profileTimers.get(id)?.forEach((timer) => clearTimeout(timer))
    this.profileTimers.delete(id)
    this.profiles.delete(id)
  }

  private removePeer(id: string) {
    this.clearProfileTimer(id)
    const wasReady = this.readyPeers.delete(id)
    this.identities.delete(id)
    if (!this.identities.size && this.active) {
      this.setStatus(
        !this.online
          ? 'offline'
          : this.peer.state !== 'ready'
            ? 'reconnecting'
            : this.readyPeers.size
              ? 'handshaking'
              : 'joined'
      )
    }
    this.rate.delete(id)
    for (const [packetId, pending] of this.pending) {
      if (pending.targets.delete(id) && pending.targets.size === 0) this.finish(packetId, 'unconfirmed')
    }
    if (wasReady) {
      recordNetworkEvent('peer-lost')
      this.events.emit('leave', id)
    }
  }

  private onDisconnect = () => {
    this.cancelRecovery()
    this.cancelDiscovery()
    this.attempts = 0
    if (!this.online) this.setStatus('offline')
    else if (!this.identities.size) this.setStatus('reconnecting')
  }
  private onPeerError = (error: Error) => {
    this.lastFailure = 'Artico signaling unavailable'
    if (!this.identities.size) this.setStatus(this.online ? 'reconnecting' : 'offline')
    this.events.emit('error', error)
  }

  private closeRoom() {
    this.cancelDiscovery()
    const previous = this.active
    this.active = undefined
    previous?.room.removeAllListeners()
    previous?.close()
    for (const peerId of this.readyPeers) this.removePeer(peerId)
  }
}
