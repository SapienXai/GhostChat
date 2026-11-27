import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'eventemitter3'
import { MAX_ROOM_PEERS, RoomSignaling } from '../src/domain/impls/Peer'
import type SocketSignaling from '../src/domain/impls/SocketSignaling'
import { parseTurnConfiguration, rtcConfiguration } from '../src/domain/impls/rtcConfiguration'

test('negotiation slots stay capped and stalled peers release their capacity', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  for (const participants of [2, 5, 10, 20, 32, 33, 40]) {
    const transport = new EventEmitter()
    const room = new RoomSignaling(transport as unknown as SocketSignaling, 'room-a')
    const admitted: string[] = []
    const expired: string[] = []
    room.onTimeout = (peerId) => expired.push(peerId)
    room.on('join', (_, peerId) => admitted.push(peerId))
    for (let id = 1; id < participants; id++) transport.emit('join', 'room-a', `peer-${id}`)
    const expected = Math.min(participants - 1, MAX_ROOM_PEERS)
    assert.equal(admitted.length, expected)
    room.negotiated('peer-1')
    context.mock.timers.tick(15_000)
    assert.equal(expired.length, expected - 1)
    transport.emit('join', 'room-a', 'replacement')
    assert.equal(admitted.at(-1), 'replacement')
    room.disconnect()
    assert.equal(transport.listenerCount('join'), 0)
    assert.equal(transport.listenerCount('signal'), 0)
  }
})

test('TURN uses optional ephemeral runtime credentials with an explicit relay policy', () => {
  const now = 4_000
  const config = {
    urls: ['turn:127.0.0.1:3479'],
    username: 'temporary',
    credential: 'fixture',
    expiresAt: 60_000,
    relayOnly: true
  }
  const parsed = parseTurnConfiguration(config, now)
  assert(parsed)
  assert.equal(rtcConfiguration(parsed, now).iceTransportPolicy, 'relay')
  assert.equal(rtcConfiguration(parsed, 60_000).iceServers?.length, 2)
  assert.equal(parseTurnConfiguration({ ...config, expiresAt: now }, now), undefined)
  assert.equal(parseTurnConfiguration({ ...config, urls: ['https://external.example'] }, now), undefined)
  assert.equal(parseTurnConfiguration({ ...config, urls: ['turn:relay.example@elsewhere.example'] }, now), undefined)
})
