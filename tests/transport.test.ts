import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'eventemitter3'
import type { Room } from '@rtco/client'
import type Peer from '../src/domain/impls/Peer'
import { RoomTransport } from '../src/domain/impls/RoomTransport'
import { parseChatMessage, SendType } from '../src/domain/protocol/chat'

class TestRoom extends EventEmitter {
  sent: { data: string; target: string }[] = []
  closed: string[] = []
  announceCount = 0
  constructor(readonly id: string) {
    super()
  }
  closePeer(id: string) {
    this.closed.push(id)
    this.emit('leave', id)
  }
  send(data: string, target: string) {
    this.sent.push({ data, target })
  }
}

class TestPeer extends EventEmitter {
  id = 'local-peer'
  state = 'ready'
  rooms: TestRoom[] = []
  users = 0
  failures = 0
  acquire() {
    this.users++
  }
  release() {
    this.users--
  }
  openRoom(id: string) {
    if (this.failures-- > 0) throw new Error('Local room creation failed')
    const room = new TestRoom(id)
    this.rooms.push(room)
    return { room: room as unknown as Room, reannounce: () => room.announceCount++, close: () => {} }
  }
}

const user = { id: 'presence-id', userId: 'a-user', username: 'A User', userAvatar: '', peerId: 'remote-peer' }
const now = Date.now()
const text = { ...user, id: 'message', type: SendType.Text as const, body: 'hello', atUsers: [], sendTime: now }
const presence = { ...user, type: SendType.SyncUser, joinTime: now, sendTime: now, lastMessageTime: 0 }
const packet = (packetId: string, message: unknown) => JSON.stringify({ packetId, message })

test('transport validates sender claims and acknowledges a retransmission without emitting it twice', () => {
  const peer = new TestPeer()
  const transport = new RoomTransport(peer as unknown as Peer, () => 'local-room', parseChatMessage)
  const seen: string[] = []
  transport.onMessage((message) => seen.push(message.id))
  transport.joinRoom()
  const room = peer.rooms[0]
  room.emit('join', 'remote-peer')
  room.emit('message', packet('bad', { ...presence, peerId: 'wrong-peer' }), 'remote-peer')
  room.emit('message', packet('presence', presence), 'remote-peer')
  room.emit('message', packet('text', { ...text, userId: 'spoof' }), 'remote-peer')
  room.emit('message', packet('text', text), 'remote-peer')
  room.emit('message', packet('text', text), 'remote-peer')
  room.emit('message', '{bad-json', 'remote-peer')
  assert.deepEqual(seen, ['presence-id', 'message'])
  assert.equal(room.sent.filter(({ data }) => JSON.parse(data).ack === 'text').length, 2)
  transport.leaveRoom()
  assert.equal(peer.users, 0)
})

test('room switches cancel stale pending sends and acknowledgements are scoped to the connected peer', () => {
  const peer = new TestPeer()
  let roomId = 'room-a'
  const transport = new RoomTransport(peer as unknown as Peer, () => roomId, parseChatMessage)
  const states: string[] = []
  transport.onDelivery(({ state }) => states.push(state))
  transport.joinRoom()
  const oldRoom = peer.rooms[0]
  oldRoom.emit('join', 'remote-peer')
  oldRoom.emit('message', packet('presence', presence), 'remote-peer')
  const message = { ...text, peerId: 'local-peer' }
  assert.equal(transport.sendMessage(message, undefined, true), 'sending')
  const { packetId } = JSON.parse(oldRoom.sent[0].data)
  oldRoom.emit('message', JSON.stringify({ ack: packetId }), 'wrong-peer')
  assert.deepEqual(states, [])
  oldRoom.emit('message', JSON.stringify({ ack: packetId }), 'remote-peer')
  assert.deepEqual(states, ['acknowledged'])
  assert.equal(transport.sendMessage(message, undefined, true), 'sending')
  roomId = 'room-b'
  transport.switchRoom()
  assert.deepEqual(states, ['acknowledged', 'unconfirmed'])
  assert.equal(peer.rooms[1].sent.length, 0)
  assert.equal(transport.sendMessage(message, undefined, true), 'local')
  peer.state = 'disconnected'
  peer.emit('disconnect')
  peer.state = 'ready'
  peer.emit('connect')
  assert.equal(peer.rooms.length, 2)
  assert.equal(peer.rooms[1].announceCount, 1)
  transport.leaveRoom()
})

test('initial rediscovery is bounded and a signaling reconnect keeps a confirmed channel', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const peer = new TestPeer()
  const transport = new RoomTransport(peer as unknown as Peer, () => 'room-a', parseChatMessage)
  const states: string[] = []
  transport.onStatus((state) => states.push(state))
  transport.joinRoom()
  const room = peer.rooms[0]
  context.mock.timers.tick(6_000)
  assert.equal(room.announceCount, 1)
  room.emit('join', 'remote-peer')
  room.emit('message', packet('presence', presence), 'remote-peer')
  peer.state = 'disconnected'
  peer.emit('disconnect')
  assert.equal(states.at(-1), 'peer-ready')
  assert.equal(transport.sendMessage({ ...text, peerId: peer.id }, undefined, true), 'sending')
  peer.state = 'ready'
  peer.emit('connect')
  assert.equal(peer.rooms.length, 1)
  assert.equal(room.announceCount, 2)
  assert.deepEqual(room.closed, [])
  transport.leaveRoom()
})

test('signaling-ready transport retries local room creation and an unexpected room close', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const peer = new TestPeer()
  peer.failures = 2
  const transport = new RoomTransport(peer as unknown as Peer, () => 'room-a', parseChatMessage)
  const states: string[] = []
  transport.onStatus((state) => states.push(state))
  transport.joinRoom()
  assert.equal(states.at(-1), 'reconnecting')
  context.mock.timers.tick(500)
  assert.equal(peer.rooms.length, 0)
  context.mock.timers.tick(1000)
  assert.equal(states.at(-1), 'joined')
  const first = peer.rooms[0]
  first.emit('join', 'remote-peer')
  assert.equal(states.at(-1), 'handshaking')
  first.emit('message', packet('presence', presence), 'remote-peer')
  assert.equal(states.at(-1), 'peer-ready')
  first.emit('close')
  assert.equal(first.listenerCount('message'), 0)
  assert.equal(states.at(-1), 'reconnecting')
  context.mock.timers.tick(500)
  assert.equal(peer.rooms.length, 2)
  assert.equal(states.at(-1), 'joined')
  peer.rooms[1].emit('close')
  transport.leaveRoom()
  context.mock.timers.tick(60_000)
  assert.equal(peer.rooms.length, 2)
  assert.equal(states.at(-1), 'offline')
})

test('a lost ACK retries the same envelope and late or duplicate ACKs cannot change terminal state', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const peer = new TestPeer()
  const transport = new RoomTransport(peer as unknown as Peer, () => 'room-a', parseChatMessage)
  const states: string[] = []
  transport.onDelivery(({ state }) => states.push(state))
  transport.joinRoom()
  const room = peer.rooms[0]
  for (const id of ['remote-peer', 'other-peer']) {
    room.emit('join', id)
    room.emit('message', packet('presence', { ...presence, peerId: id, userId: id }), id)
  }
  assert.equal(transport.sendMessage({ ...text, peerId: peer.id }, undefined, true), 'sending')
  const first = room.sent[0].data
  const ack = JSON.stringify({ ack: JSON.parse(first).packetId })
  context.mock.timers.tick(900)
  assert.deepEqual(
    room.sent.map(({ data }) => data),
    [first, first, first, first]
  )
  room.emit('message', ack, 'other-peer')
  room.emit('message', ack, 'remote-peer')
  context.mock.timers.tick(20_000)
  assert.deepEqual(states, ['acknowledged'])
  assert.equal(room.sent.length, 4)
  assert.equal(transport.sendMessage({ ...text, peerId: peer.id }, undefined, true), 'sending')
  const late = JSON.stringify({ ack: JSON.parse(room.sent.at(-1)!.data).packetId })
  room.emit('close')
  room.emit('message', late, 'remote-peer')
  assert.deepEqual(states, ['acknowledged', 'unconfirmed'])
  transport.leaveRoom()
})

test('a channel without a valid profile times out and reannounces without closing a healthy peer', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const peer = new TestPeer()
  const transport = new RoomTransport(peer as unknown as Peer, () => 'local-room', parseChatMessage)
  const states: string[] = []
  transport.onStatus((state) => states.push(state))
  transport.joinRoom()
  const room = peer.rooms[0]
  room.emit('join', 'stalled')
  assert.equal(states.at(-1), 'handshaking')
  assert.equal(transport.sendMessage(text, undefined, true), 'local')
  room.emit('join', 'remote-peer')
  room.emit('message', packet('profile', presence), 'remote-peer')
  assert.equal(states.at(-1), 'peer-ready')
  context.mock.timers.tick(25_000)
  assert.deepEqual(room.closed, ['stalled'])
  context.mock.timers.tick(500)
  assert.equal(room.announceCount, 1)
  assert.equal(states.at(-1), 'peer-ready')
  assert.equal(peer.rooms.length, 1)
  transport.leaveRoom()
})

test('room setup continues retrying after the initial recovery window', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const peer = new TestPeer()
  peer.failures = 7
  const transport = new RoomTransport(peer as unknown as Peer, () => 'local-room', parseChatMessage)
  const states: string[] = []
  transport.onStatus((state) => states.push(state))
  transport.joinRoom()
  for (const delay of [500, 1000, 2000, 4000, 8000]) context.mock.timers.tick(delay)
  assert.equal(states.at(-1), 'failed')
  context.mock.timers.tick(16000)
  context.mock.timers.tick(30000)
  assert.equal(states.at(-1), 'joined')
  assert.equal(peer.rooms.length, 1)
  transport.leaveRoom()
})

test('multi-transport sends report each direct recipient once and ignore other acknowledgements', () => {
  const peer = new TestPeer()
  const transport = new RoomTransport(peer as unknown as Peer, () => 'room', parseChatMessage)
  const confirmed: string[] = []
  const aggregate: string[] = []
  transport.onDirectReceipt((id, source) => confirmed.push(id + ':' + source))
  transport.onDelivery(({ state }) => aggregate.push(state))
  transport.joinRoom()
  const room = peer.rooms[0]
  for (const source of ['first', 'second']) {
    room.emit('join', source)
    room.emit('message', packet('sync-' + source, { ...presence, userId: source, peerId: source }), source)
  }
  assert.equal(transport.sendMessage({ ...text, peerId: 'local-peer' }, undefined, true, true), 'sending')
  const { packetId } = JSON.parse(room.sent[0].data)
  const ack = JSON.stringify({ ack: packetId })
  room.emit('message', ack, 'not-a-target')
  room.emit('message', ack, 'first')
  room.emit('message', ack, 'first')
  assert.deepEqual(confirmed, ['message:first'])
  room.emit('message', ack, 'second')
  assert.deepEqual(confirmed, ['message:first', 'message:second'])
  assert.deepEqual(aggregate, [])
  transport.leaveRoom()
})
