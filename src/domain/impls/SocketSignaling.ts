import { EventEmitter } from 'eventemitter3'
import { io, type Socket } from 'socket.io-client'
import type { InSignalMessage, OutSignalMessage, SignalingEvents, SignalingState } from '@rtco/client'

import { recordNetworkEvent } from './networkDiagnostics'

export const ARTICO_SIGNALING_URL = 'https://0.artico.dev:443'

interface ServerEvents {
  open: (id: string) => void
  error: (message: unknown) => void
  signal: (message: InSignalMessage) => void
  join: SignalingEvents['join']
}

interface ClientEvents {
  signal: (message: OutSignalMessage) => void
  join: (roomId: string, metadata?: string) => void
}

export default class SocketSignaling extends EventEmitter<SignalingEvents> {
  private stateValue: SignalingState = 'disconnected'
  private readonly socket: Socket<ServerEvents, ClientEvents>
  private users = 0
  private attempts = 0
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    readonly id: string,
    readonly url = ARTICO_SIGNALING_URL
  ) {
    super()
    this.socket = io(url, {
      autoConnect: false,
      transports: ['websocket'],
      reconnection: false,
      timeout: 7000,
      query: { id }
    })
    this.socket.on('connect', () => {
      this.stateValue = 'connected'
      recordNetworkEvent('socket-connected')
    })
    this.socket.on('open', (confirmedId) => {
      if (confirmedId !== this.id || !this.users || this.stateValue !== 'connected') return
      clearTimeout(this.timer)
      this.stateValue = 'ready'
      recordNetworkEvent('signaling-ready')
      this.attempts = 0
      this.emit('connect', this.id)
    })
    this.socket.on('connect_error', () => this.retry())
    this.socket.on('disconnect', () => this.retry())
    this.socket.on('error', () => this.retry())
    this.socket.on('join', (roomId, peerId, metadata) => {
      if (this.state === 'ready') this.emit('join', roomId, peerId, metadata)
    })
    this.socket.on('signal', (message) => {
      if (this.state !== 'ready' || !message || message.target !== this.id) return
      if (typeof message.session !== 'string' || message.session.length > 1200) return
      if (!message.signal || !message.signal.data || typeof message.signal.data !== 'object') return
      if (message.signal.type === 'sdp') {
        if (
          !['offer', 'answer'].includes(message.signal.data.type) ||
          typeof message.signal.data.sdp !== 'string' ||
          message.signal.data.sdp.length > 65_536
        )
          return
      } else if (message.signal.type === 'candidate') {
        if (typeof message.signal.data.candidate !== 'string' || message.signal.data.candidate.length > 4096) return
      } else return
      this.emit('signal', message)
    })
  }

  get state() {
    return this.stateValue
  }

  acquire() {
    this.users += 1
    if (this.users !== 1) return
    globalThis.addEventListener?.('online', this.resume)
    globalThis.addEventListener?.('offline', this.pause)
    this.resume()
  }

  release() {
    if (!this.users) return
    this.users -= 1
    if (this.users === 0) {
      globalThis.removeEventListener?.('online', this.resume)
      globalThis.removeEventListener?.('offline', this.pause)
      clearTimeout(this.timer)
      this.attempts = 0
      this.stateValue = 'disconnected'
      this.socket.disconnect()
    }
  }

  signal(message: OutSignalMessage) {
    if (this.state === 'ready' && this.socket.connected) this.socket.emit('signal', message)
  }

  join(roomId: string, metadata?: string) {
    if (this.state === 'ready' && this.socket.connected) this.socket.emit('join', roomId, metadata)
  }

  private resume = () => {
    if (!this.users || this.state !== 'disconnected' || globalThis.navigator?.onLine === false) return
    clearTimeout(this.timer)
    this.connect()
  }

  private pause = () => {
    clearTimeout(this.timer)
    if (this.stateValue === 'disconnected') return
    this.stateValue = 'disconnected'
    this.socket.disconnect()
    this.emit('disconnect')
  }

  private connect() {
    this.stateValue = 'connecting'
    this.timer = setTimeout(() => this.retry(), 10_000)
    this.socket.connect()
  }

  private retry() {
    if (this.state === 'disconnected' || !this.users) return
    clearTimeout(this.timer)
    const wasReady = this.state === 'ready'
    this.stateValue = 'disconnected'
    this.socket.disconnect()
    recordNetworkEvent('signaling-retry')
    if (wasReady) this.emit('disconnect')
    this.emit('error', new Error('Signaling unavailable. Reconnecting…'))
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempts++, 5))
    this.timer = setTimeout(
      () => {
        this.resume()
      },
      delay * (0.75 + 0.25 * Math.random())
    )
  }
}
