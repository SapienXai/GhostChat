import type { Event } from 'nostr-tools/pure'
import { nanoid } from 'nanoid'
import Peer from '../impls/Peer'
import { RoomTransport, type RoomStatus } from '../impls/RoomTransport'
import { MAX_FRAME_LENGTH } from './envelope'

type Packet = {
  type: 'SyncUser' | 'PrivateEnvelope'
  id: string
  userId: string
  username: string
  userAvatar: string
  sendTime: number
  peerId: string
  body?: string
}

function parse(value: unknown): Packet | null {
  if (!value || typeof value !== 'object') return null
  const packet = value as Partial<Packet>
  if (
    (packet.type !== 'SyncUser' && packet.type !== 'PrivateEnvelope') ||
    typeof packet.id !== 'string' ||
    !/^[\w-]{1,80}$/.test(packet.id) ||
    typeof packet.peerId !== 'string' ||
    !/^[\w-]{1,80}$/.test(packet.peerId) ||
    packet.userId !== packet.peerId ||
    typeof packet.sendTime !== 'number' ||
    !Number.isSafeInteger(packet.sendTime) ||
    packet.sendTime > Date.now() + 30_000 ||
    (packet.type === 'PrivateEnvelope' && (typeof packet.body !== 'string' || packet.body.length > MAX_FRAME_LENGTH))
  )
    return null

  return {
    id: packet.id,
    type: packet.type,
    peerId: packet.peerId,
    userId: packet.peerId,
    username: 'Private peer',
    userAvatar: '',
    sendTime: packet.sendTime,
    body: packet.type === 'PrivateEnvelope' ? packet.body : undefined
  }
}

export class WebRtcTransport {
  private readonly transport: RoomTransport<Packet>
  private readonly off: (() => void)[]
  private ready = false

  constructor(room: string, status: (state: RoomStatus) => void, receive: (event: Event) => void) {
    const transport = new RoomTransport(Peer.getInstance(), () => room, parse)
    this.transport = transport
    this.off = [
      transport.onStatus((state) => {
        this.ready = state === 'peer-ready'
        status(state)
      }),
      transport.onJoinRoom((peer) => transport.sendMessage(this.packet('SyncUser'), peer)),
      transport.onMessage((packet) => {
        if (packet.type === 'PrivateEnvelope' && packet.body) receive(JSON.parse(packet.body))
      })
    ]
    transport.joinRoom()
  }

  send(event: Event) {
    if (!this.ready) return false
    return this.transport.sendMessage(this.packet('PrivateEnvelope', JSON.stringify(event))) === 'unconfirmed'
  }

  close() {
    this.off.forEach((unsubscribe) => unsubscribe())
    this.transport.leaveRoom()
  }

  private packet(type: Packet['type'], body?: string): Packet {
    const id = this.transport.peerId
    return {
      type,
      body,
      id: nanoid(),
      username: 'Private peer',
      userAvatar: '',
      userId: id,
      peerId: id,
      sendTime: Date.now()
    }
  }
}
