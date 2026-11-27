import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHistoryStore, legacyEntries } from '../src/domain/impls/historyStore'
import { MESSAGE_LIST_STORAGE_KEY as key } from '../src/constants/config'

const date = Date.now()
const message = (id: string) => ({
  type: 'normal',
  id,
  body: id,
  userId: 'a-user',
  username: 'A User',
  userAvatar: '',
  sendTime: date,
  receiveTime: date,
  atUsers: [],
  likeUsers: [],
  hateUsers: [],
  fromInfo: {
    origin: 'https://example.com',
    href: 'https://example.com/private?s=secret#private',
    hostname: 'example.com',
    title: 'private'
  }
})

test('stored legacy arrays and JSON snapshots are validated and sanitized', () => {
  const entries = legacyEntries(JSON.stringify([message('original'), null, { type: 'normal', id: 'invalid' }]), key)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].fromInfo?.href, 'https://example.com')
  assert.equal(entries[0].fromInfo?.title, 'example.com')
})

test('idempotent migration and concurrent tab writes preserve messages and isolate origins', async () => {
  const store = createHistoryStore()
  const origin = 'https://storage-test.example'
  await Promise.all([
    store(origin, { key, action: 'migrate', entries: [message('legacy')] }),
    store(origin, { key, action: 'merge', entries: [message('tab-a')] }),
    store(origin, { key, action: 'merge', entries: [message('tab-b')] })
  ])
  await store(origin, { key, action: 'migrate', entries: [message('legacy')] })
  await store(origin, { key, action: 'merge', entries: [{ ...message('legacy'), body: 'overwritten' }] })
  const saved = await store(origin, { key, action: 'get' })
  assert.deepEqual(saved?.entries.map((item) => item.id).sort(), ['legacy', 'tab-a', 'tab-b'])
  assert.equal(saved?.entries.find((item) => item.id === 'legacy')?.body, 'legacy')
  assert.equal(saved?.migrated, true)
  assert.equal(await store('https://another-origin.example', { key, action: 'get' }), undefined)
})
