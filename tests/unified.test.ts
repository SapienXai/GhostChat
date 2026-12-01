import assert from 'node:assert/strict'
import test from 'node:test'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { createDomainRoomId, GLOBAL_LOBBY_ROOM_ID } from '../src/utils/roomRouting'
import {
  advertise,
  attest,
  discover,
  readRoomPacket,
  roomSecret,
  seconds,
  topicFor,
  verifiedPeer,
  wrapRoomPacket
} from '../src/domain/unified/protocol'
import { isRelayUserId, relayUserId, validBody } from '../src/domain/unified/channel'

test('room topics are canonical and each scoped identity is stable and independent', async () => {
  const topic = await topicFor(createDomainRoomId('app.example.com'))
  const global = await topicFor(GLOBAL_LOBBY_ROOM_ID)
  assert.equal(topic, await topicFor(createDomainRoomId('www.example.com')))
  const root = generateSecretKey()
  const key = await roomSecret(root, topic)
  assert.deepEqual(key, await roomSecret(root, topic))
  assert.notDeepEqual(key, await roomSecret(root, global))
  assert.notDeepEqual(key, await roomSecret(generateSecretKey(), topic))
  assert(isRelayUserId(relayUserId(getPublicKey(key))))
  assert(!validBody('![image](data:image/png;base64,abc)'))
  assert(!validBody('聲'.repeat(550)))
})

test('signed discovery and direct challenges bind the author, scope, channel and fresh nonce', async () => {
  const topic = await topicFor(GLOBAL_LOBBY_ROOM_ID)
  const key = generateSecretKey()
  const event = advertise(topic, key)
  assert.equal(discover(JSON.parse(JSON.stringify(event)), topic), getPublicKey(key))
  assert.equal(discover({ ...JSON.parse(JSON.stringify(event)), sig: '0'.repeat(128) }, topic), undefined)
  const answer = JSON.parse(JSON.stringify(attest(topic, key, 'from', 'to', 'fresh')))
  assert.equal(verifiedPeer(answer, topic, 'from', 'to', 'fresh'), getPublicKey(key))
  assert.equal(verifiedPeer(answer, topic, 'other', 'to', 'fresh'), undefined)
  assert.equal(verifiedPeer(answer, topic, 'from', 'to', 'replayed'), undefined)
  assert.equal(verifiedPeer(answer, 'other-room', 'from', 'to', 'fresh'), undefined)
})

test('room packets bind the signed sender, target, room and replay window', async () => {
  const topic = await topicFor(GLOBAL_LOBBY_ROOM_ID)
  const key = generateSecretKey()
  const receiver = generateSecretKey()
  const to = getPublicKey(receiver)
  const payload = {
    type: 'text',
    id: 'one',
    name: 'Synthetic',
    body: 'Only for the chosen recipient',
    token: 'challenge'
  } as const
  const encrypted = wrapRoomPacket(payload, key, to, topic)
  const event = JSON.parse(JSON.stringify(encrypted))
  assert(!JSON.stringify(event).includes(payload.body))
  assert(!JSON.stringify(event).includes(topic))
  assert.deepEqual(readRoomPacket(event, receiver, to, topic, seconds()), { author: getPublicKey(key), payload })
  assert.equal(readRoomPacket(event, receiver, to, 'wrong-room', seconds()), undefined)
  assert.equal(readRoomPacket(event, receiver, to, topic, seconds() + 30), undefined)
  assert.equal(readRoomPacket(event, generateSecretKey(), to, topic, seconds()), undefined)
  assert.equal(
    readRoomPacket({ ...JSON.parse(JSON.stringify(encrypted)), content: 'tampered' }, receiver, to, topic, seconds()),
    undefined
  )
})
