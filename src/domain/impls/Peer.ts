import { nanoid } from 'nanoid'
import { Artico } from '@rtco/client'
import type { InSignalMessage, Signaling, SignalingEvents } from '@rtco/client'
import { EventEmitter } from 'eventemitter3'
import SocketSignaling from './SocketSignaling'
import { recordNetworkEvent } from './networkDiagnostics'
import { parseTurnConfiguration, rtcConfiguration } from './rtcConfiguration'

export const MAX_ROOM_PEERS = 32
const MAX_PENDING_ICE_CANDIDATES = 32
const NEGOTIATION_TIMEOUT_MS = 15_000
const VALID_PEER_ID = /^[a-zA-Z0-9_-]{1,80}$/

// Scope Artico's listeners and ICE buffers to a single room lifetime.
export class RoomSignaling extends EventEmitter<SignalingEvents> implements Signaling {
  private readonly sessions = new Map<
    string,
    {
      id?: string
      candidates: InSignalMessage[]
      timer?: ReturnType<typeof setTimeout>
      started: boolean
      outgoing: boolean
      negotiated?: boolean
      competing?: { id: string; candidates: InSignalMessage[] }
    }
  >()
  onTimeout?: (peerId: string) => void
  onReplace?: (peerId: string) => void

  constructor(
    private readonly transport: SocketSignaling,
    private readonly roomId: string
  ) {
    super()
    transport.on('join', this.onJoin)
    transport.on('signal', this.onSignal)
  }

  get id() {
    return this.transport.id
  }
  get state() {
    return this.transport.state
  }
  get peerIds() {
    return [...this.sessions.keys()]
  }
  connect() {}
  disconnect() {
    this.transport.off('join', this.onJoin)
    this.transport.off('signal', this.onSignal)
    for (const session of this.sessions.values()) clearTimeout(session.timer)
    this.sessions.clear()
    this.onTimeout = undefined
    this.onReplace = undefined
    this.removeAllListeners()
  }

  private reserve(peerId: string) {
    if (peerId === this.id || typeof peerId !== 'string' || !VALID_PEER_ID.test(peerId)) return
    const existing = this.sessions.get(peerId)
    if (existing) return existing
    if (this.sessions.size >= MAX_ROOM_PEERS) return
    const session = {
      candidates: [],
      started: false,
      outgoing: false,
      timer: setTimeout(() => {
        recordNetworkEvent('negotiation-timeout')
        this.forget(peerId)
        this.onTimeout?.(peerId)
      }, NEGOTIATION_TIMEOUT_MS)
    }
    this.sessions.set(peerId, session)
    return this.sessions.get(peerId)
  }

  private onJoin: SignalingEvents['join'] = (roomId, peerId, metadata) => {
    if (roomId !== this.roomId || this.sessions.has(peerId)) return
    const session = this.reserve(peerId)
    if (!session) return
    session.started = true
    session.outgoing = true
    recordNetworkEvent('remote-discovered')
    this.emit('join', roomId, peerId, metadata)
  }

  private onSignal = (message: InSignalMessage) => {
    if (!message.session.startsWith(`room:${this.roomId}:call:`)) return
    const existing = this.sessions.has(message.source)
    let session = this.reserve(message.source)
    if (!session) return
    if (!existing) recordNetworkEvent('remote-discovered')
    const offer = message.signal.type === 'sdp' && message.signal.data.type === 'offer'
    if (session.outgoing && !session.negotiated && this.id > message.source && session.id !== message.session) {
      if (message.signal.type === 'candidate') {
        session.competing ??= { id: message.session, candidates: [] }
        const competing = session.competing
        if (competing.id === message.session && competing.candidates.length < MAX_PENDING_ICE_CANDIDATES)
          competing.candidates.push(message)
        return
      }
    }
    if (session.outgoing && offer && session.id !== message.session) {
      if (session.negotiated || this.id < message.source || !this.onReplace) return
      // The larger ID yields to the other offer. Close the old Artico Call before admitting its replacement.
      const competing = session.competing
      this.onReplace(message.source)
      this.forget(message.source)
      session = this.reserve(message.source)
      if (!session) return
      if (competing?.id === message.session) session.candidates = competing.candidates
    }
    if (session.id && session.id !== message.session) {
      if (session.started || !offer) return
      session.candidates.length = 0
    }
    // Early remote candidates cannot claim the session of an outbound call.
    if (session.outgoing && !session.id) return
    if (!session.started && message.signal.type === 'sdp' && !offer) return
    session.id = message.session
    recordNetworkEvent(
      message.signal.type === 'candidate' ? 'ice-received' : offer ? 'offer-received' : 'answer-received'
    )
    if (message.signal.type === 'candidate' && !session.started) {
      if (session.candidates.length < MAX_PENDING_ICE_CANDIDATES) session.candidates.push(message)
      return
    }
    if (!session.started && (message.signal.type !== 'sdp' || message.signal.data.type !== 'offer')) return
    session.started = true
    this.emit('signal', message)
    for (const candidate of session.candidates.splice(0)) this.emit('signal', candidate)
  }

  negotiated(peerId: string) {
    const session = this.sessions.get(peerId)
    if (!session) return
    clearTimeout(session.timer)
    session.timer = undefined
    session.negotiated = true
    session.competing = undefined
  }

  forget(peerId: string) {
    clearTimeout(this.sessions.get(peerId)?.timer)
    this.sessions.delete(peerId)
  }

  signal(message: Parameters<Signaling['signal']>[0]) {
    const session = this.sessions.get(message.target)
    if (session) {
      session.id = message.session
      recordNetworkEvent(
        message.signal.type === 'candidate'
          ? 'ice-sent'
          : message.signal.data.type === 'offer'
            ? 'offer-sent'
            : 'answer-sent'
      )
      this.transport.signal(message)
    }
  }

  join(roomId: string, metadata?: string) {
    this.transport.join(roomId, metadata)
  }
}

export default class Peer extends SocketSignaling {
  private static instance: Peer | undefined
  private turn: ReturnType<typeof parseTurnConfiguration>

  static getInstance() {
    return (Peer.instance ??= new Peer(nanoid(), import.meta.env.WXT_GHOSTCHAT_SIGNALING_URL))
  }

  configureTurn(value: unknown) {
    this.turn = parseTurnConfiguration(value)
  }

  openRoom(roomId: string, onNegotiationTimeout?: () => void) {
    const signaling = new RoomSignaling(this, roomId)
    try {
      const artico = new Artico({
        signaling,
        debug: 0,
        rtcConfig: rtcConfiguration(this.turn)
      })
      const room = artico.join(roomId)
      signaling.onReplace = (peerId) => room.closePeer(peerId)
      signaling.onTimeout = (peerId) => {
        room.closePeer(peerId)
        onNegotiationTimeout?.()
      }
      room.on('join', (peerId) => signaling.negotiated(peerId))
      room.on('leave', (peerId) => signaling.forget(peerId))
      return {
        room,
        get peerIds() {
          return signaling.peerIds
        },
        reannounce: () => signaling.join(roomId),
        close: () => {
          room.leave()
          artico.close()
        }
      }
    } catch (error) {
      signaling.disconnect()
      throw error
    }
  }
}
