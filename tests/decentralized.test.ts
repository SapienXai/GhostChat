import assert from 'node:assert/strict'
import test from 'node:test'
import { createRumor, createSeal, createWrap } from 'nostr-tools/nip59'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { open, privateRoomId, seal } from '../src/domain/decentralized/envelope'

test('private room naming is symmetric and contains neither paired public key', async () => {
  const first = generateSecretKey()
  const second = generateSecretKey()
  const room = await privateRoomId(first, getPublicKey(second))
  assert.equal(room, await privateRoomId(second, getPublicKey(first)))
  assert.notEqual(room, await privateRoomId(first, getPublicKey(generateSecretKey())))
  assert(![getPublicKey(first), getPublicKey(second)].includes(room))
})

test('gift wrap exposes only a transient sender and the recipient and round-trips authenticated data', () => {
  const sender = generateSecretKey()
  const recipient = generateSecretKey()
  const to = getPublicKey(recipient)
  const from = getPublicKey(sender)
  const time = Math.floor(Date.now() / 1000)
  const payload = { type: 'message', text: 'synthetic private content' } as const
  const event = seal(payload, sender, to)
  assert.equal(event.kind, 1059)
  assert.deepEqual(event.tags, [['p', to]])
  assert.notEqual(event.pubkey, from)
  assert(!JSON.stringify(event).includes(payload.text))
  assert(!JSON.stringify(event).includes(from))
  assert.deepEqual(open(event, recipient, from, time), payload)

  const receipt = { type: 'receipt', id: event.id } as const
  assert.deepEqual(open(seal(receipt, recipient, from), sender, to, time), receipt)
  const longMessage = { type: 'message', text: '語'.repeat(1000) } as const
  assert.deepEqual(open(seal(longMessage, sender, to), recipient, from, time), longMessage)
  assert.equal(open(event, recipient, getPublicKey(generateSecretKey()), time), undefined)
  assert.equal(open(event, generateSecretKey(), from, time), undefined)
  assert.equal(open({ ...event, content: 'changed' }, recipient, from, time), undefined)
  assert.equal(open(event, recipient, from, time + 60), undefined)
})

test('private network rejects signed events outside the protocol and oversized or invalid payloads', () => {
  const sender = generateSecretKey()
  const recipient = generateSecretKey()
  const to = getPublicKey(recipient)
  const from = getPublicKey(sender)
  const time = Math.floor(Date.now() / 1000)
  const nonGhostChat = createRumor({ kind: 14, tags: [['p', to]], content: 'Standard NIP-17 text' }, sender)
  const wrap = createWrap(createSeal(nonGhostChat, sender, to), to)
  assert.equal(open(wrap, recipient, from, time), undefined)
  assert.equal(open(seal({ type: 'message', text: 'x'.repeat(1001) }, sender, to), recipient, from, time), undefined)
  assert.equal(open(seal({ type: 'receipt', id: 'not-an-event-id' }, sender, to), recipient, from, time), undefined)
})
