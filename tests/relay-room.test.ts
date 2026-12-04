import assert from 'node:assert/strict'
import test from 'node:test'
import { generateSecretKey, getPublicKey, type Event } from 'nostr-tools/pure'
import { GLOBAL_LOBBY_ROOM_ID } from '../src/utils/roomRouting'
import { RelayRoom } from '../src/domain/unified/RelayRoom'
import { advertise, attest, readRoomPacket, seconds, topicFor, wrapRoomPacket } from '../src/domain/unified/protocol'
import type { RelayOutput } from '../src/domain/unified/channel'

async function setup() {
  const listeners = new Map<string, (event: Event) => void>()
  const published: Event[] = []
  const relay = {
    subscribe(id: string, _filter: unknown, receive: (event: Event) => void) {
      listeners.set(id[0], receive)
      return () => {
        listeners.delete(id[0])
      }
    },
    publish(event: Event) {
      published.push(event)
    }
  }
  const topic = await topicFor(GLOBAL_LOBBY_ROOM_ID)
  const secret = generateSecretKey()
  const room = new RelayRoom(topic, secret, [relay])
  const local = getPublicKey(secret)
  const output: RelayOutput[] = []
  const tab = {
    port: { postMessage: (message: RelayOutput) => output.push(message), disconnect() {} },
    tabId: 1,
    rtc: 'local-rtc',
    bindings: new Map<string, string>()
  }
  room.add(tab)
  return { listeners, published, topic, secret, room, local, output, tab }
}

test('signed messages that arrive before discovery are released once by the matching advertiser', async () => {
  const { listeners, published, topic, room, local, output, tab } = await setup()
  const sender = generateSecretKey()
  const other = generateSecretKey()
  const incoming = { type: 'text', id: 'early', name: 'test', body: 'synthetic', token: 'token' } as const
  const message = wrapRoomPacket(incoming, sender, local, topic)
  listeners.get('p')!(message)
  listeners.get('t')!(advertise(topic, other))
  assert.equal(output.filter(({ type }) => type === 'text').length, 0)
  listeners.get('t')!(advertise(topic, sender))
  listeners.get('p')!(message)
  assert.equal(output.filter(({ type }) => type === 'text').length, 1)
  assert(!published.some((event) => event.kind === 1059))
  room.onInput(tab, { type: 'received', id: incoming.id, key: getPublicKey(sender) })
  const receipt = published.find((event) => event.kind === 1059)!
  assert.deepEqual(readRoomPacket(receipt, sender, getPublicKey(sender), topic, seconds())?.payload, {
    type: 'receipt',
    id: 'early',
    token: 'token'
  })
  room.close()
})

test('a resumed tab replaces its stale port and receives a receipt for the original token', async () => {
  const { listeners, room, tab, output, topic, local, published } = await setup()
  const receiver = generateSecretKey()
  const recipient = getPublicKey(receiver)
  const input = {
    type: 'send',
    id: 'before-reconnect',
    body: 'synthetic',
    name: 'test',
    avatar: '',
    token: 'stable'
  } as const
  listeners.get('t')!(advertise(topic, receiver))
  room.onInput(tab, input)
  room.tick(Date.now() + 3_000)
  const original = published.find((event) => event.kind === 1059)!
  assert.equal(readRoomPacket(original, receiver, recipient, topic, seconds())?.payload.token, 'stable')

  const replacementOutput: RelayOutput[] = []
  const resumed = {
    ...tab,
    port: { ...tab.port, postMessage: (message: RelayOutput) => replacementOutput.push(message) }
  }
  room.add(resumed)
  room.onInput(resumed, input)
  listeners.get('p')!(wrapRoomPacket({ type: 'receipt', id: input.id, token: input.token }, receiver, local, topic))
  assert.equal(room.sessions.size, 1)
  assert(!output.some((row) => row.type === 'delivery'))
  assert(replacementOutput.some((row) => row.type === 'delivery' && row.delivered && row.viaRelay))
  room.close()
})

test('embedded discovery is authenticated and remains inside the encrypted envelope', async () => {
  const { listeners, topic, room, local, output } = await setup()
  const sender = generateSecretKey()
  const wrong = advertise(topic, generateSecretKey())
  const payload = { type: 'text', id: 'late', name: 'test', body: 'message with membership', token: 'token' } as const
  listeners.get('p')!(wrapRoomPacket(payload, sender, local, topic, wrong))
  assert.equal(output.filter(({ type }) => type === 'text').length, 0)
  const event = wrapRoomPacket(payload, sender, local, topic, advertise(topic, sender))
  assert(!JSON.stringify(event).includes(getPublicKey(sender)))
  listeners.get('p')!(event)
  assert.equal(output.filter(({ type }) => type === 'text').length, 1)
  room.close()
})

test('first send waits for discovery and an early direct receipt clears only its later verified recipient', async () => {
  const { listeners, published, topic, room, local, output, tab } = await setup()
  const direct = generateSecretKey()
  const other = generateSecretKey()
  room.onInput(tab, { type: 'send', id: 'first', body: 'synthetic', name: 'test', avatar: '', token: 'stable-token' })
  room.onInput(tab, { type: 'receipt', id: 'first', peer: 'direct-rtc' })
  room.onInput(tab, {
    type: 'verify',
    peer: 'direct-rtc',
    nonce: 'fresh',
    proof: attest(topic, direct, 'direct-rtc', 'local-rtc', 'fresh')
  })
  listeners.get('t')!(advertise(topic, direct))
  listeners.get('t')!(advertise(topic, other))
  room.tick(Date.now() + 3_000)
  const deliveries = published.filter((event) => event.kind === 1059)
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0]!.tags[0]![1], getPublicKey(other))
  const payload = readRoomPacket(deliveries[0]!, other, getPublicKey(other), topic, seconds())!.payload
  assert.equal(payload.token, 'stable-token')
  listeners.get('p')!(wrapRoomPacket({ type: 'receipt', id: 'first', token: payload.token }, direct, local, topic))
  assert(!output.some((row) => row.type === 'delivery' && row.delivered))
  listeners.get('p')!(wrapRoomPacket({ type: 'receipt', id: 'first', token: payload.token }, other, local, topic))
  assert(output.some((row) => row.type === 'delivery' && row.delivered))
  room.close()
})
