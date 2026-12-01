import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'eventemitter3'
import { Artico } from '@rtco/client'
import { MAX_ROOM_PEERS, RoomSignaling } from '../src/domain/impls/Peer'
import type SocketSignaling from '../src/domain/impls/SocketSignaling'
import { parseTurnConfiguration, rtcConfiguration } from '../src/domain/impls/rtcConfiguration'

test('the pinned Artico patch gates ICE on remote SDP and cleans up the failed peer', async () => {
  const previous = globalThis.RTCPeerConnection
  const remote = Promise.withResolvers<void>()
  const trace: string[] = []
  const instances: MockConnection[] = []
  class MockConnection {
    signalingState: RTCSignalingState = 'stable'
    iceConnectionState: RTCIceConnectionState = 'new'
    remoteDescription?: RTCSessionDescriptionInit
    localDescription?: RTCSessionDescriptionInit
    oniceconnectionstatechange?: () => void
    onnegotiationneeded?: () => void
    channel?: { label: string; readyState: string; close(): void; onerror?: (event: Event) => void }

    constructor(readonly config: RTCConfiguration) {
      instances.push(this)
    }

    async setRemoteDescription(description: RTCSessionDescriptionInit) {
      trace.push('remote started')
      await remote.promise
      this.remoteDescription = description
      trace.push('remote set')
    }

    async addIceCandidate(candidate: RTCIceCandidateInit) {
      assert(this.remoteDescription)
      trace.push(candidate.candidate!)
    }

    async setLocalDescription() {
      this.localDescription = { type: this.remoteDescription ? 'answer' : 'offer', sdp: 'fixture' }
    }

    createDataChannel() {
      this.channel = { label: 'fixture', readyState: 'connecting', close() {} }
      return this.channel
    }

    close() {
      this.signalingState = 'closed'
    }
  }
  const forwarded: unknown[] = []
  const transport = Object.assign(new EventEmitter(), {
    id: 'local',
    state: 'ready',
    join: () => {},
    signal: (message: unknown) => forwarded.push(message)
  })
  const signaling = new RoomSignaling(transport as unknown as SocketSignaling, 'fixture')
  const rtcConfig: RTCConfiguration = { iceTransportPolicy: 'relay', iceServers: [{ urls: 'turn:fixture.invalid' }] }
  globalThis.RTCPeerConnection = MockConnection as unknown as typeof RTCPeerConnection
  const artico = new Artico({ signaling, rtcConfig, debug: 0 })
  const room = artico.join('fixture')
  const receive = (signal: object, session = 'room:fixture:call:expected') =>
    transport.emit('signal', { source: 'remote', target: 'local', session, signal })
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  try {
    receive({ type: 'candidate', data: { candidate: 'first' } })
    receive({ type: 'sdp', data: { type: 'offer', sdp: 'fixture' } })
    receive({ type: 'candidate', data: { candidate: 'second' } })
    receive({ type: 'sdp', data: { type: 'offer', sdp: 'competing offer' } }, 'room:fixture:call:other')
    assert.equal(instances.length, 1)
    assert.deepEqual(instances[0].config, rtcConfig)
    assert.deepEqual(trace, ['remote started'])
    remote.resolve()
    await tick()
    assert.deepEqual(trace, ['remote started', 'remote set', 'first', 'second'])
    assert.equal(forwarded.length, 1)
    assert.deepEqual(room.peers, ['remote'])
    const baseListeners = signaling.listenerCount('signal') - 1
    room.closePeer('remote')
    assert.equal(instances[0].signalingState, 'closed')
    assert.deepEqual(room.peers, [])
    assert.equal(signaling.listenerCount('signal'), baseListeners)

    transport.emit('join', 'fixture', 'outgoing')
    const outgoing = instances[1]
    outgoing.onnegotiationneeded?.()
    await tick()
    outgoing.iceConnectionState = 'failed'
    outgoing.oniceconnectionstatechange?.()
    assert.equal(outgoing.signalingState, 'closed')
    assert.deepEqual(room.peers, [])
    transport.emit('join', 'fixture', 'channel-error')
    const failingChannel = instances[2]
    failingChannel.channel?.onerror?.(new Event('error'))
    assert.equal(failingChannel.signalingState, 'closed')
    assert.deepEqual(room.peers, [])
  } finally {
    room.leave()
    artico.close()
    globalThis.RTCPeerConnection = previous
  }
  assert.equal(transport.listenerCount('signal'), 0)
})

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

test('competing offers use one deterministic initiator and do not replace an established call', () => {
  for (const local of ['a-peer', 'z-peer']) {
    const remote = local === 'a-peer' ? 'z-peer' : 'a-peer'
    const transport = Object.assign(new EventEmitter(), { id: local, signal() {} })
    const room = new RoomSignaling(transport as unknown as SocketSignaling, 'fixture')
    const forwarded: string[] = []
    const replaced: string[] = []
    room.on('signal', (message) => forwarded.push(message.session))
    room.onReplace = (peerId) => replaced.push(peerId)
    transport.emit('join', 'fixture', remote)
    room.signal({
      target: remote,
      session: 'room:fixture:call:local',
      signal: { type: 'sdp', data: { type: 'offer', sdp: 'fixture', toJSON: () => ({ type: 'offer' }) } }
    })
    const offer = (id: string) =>
      transport.emit('signal', {
        source: remote,
        target: local,
        session: `room:fixture:call:${id}`,
        signal: { type: 'sdp', data: { type: 'offer' } }
      })
    offer('remote')
    room.negotiated(remote)
    offer('late')
    assert.deepEqual(replaced, local === 'a-peer' ? [] : [remote])
    assert.deepEqual(forwarded, local === 'a-peer' ? [] : ['room:fixture:call:remote'])
    room.disconnect()
  }
})
