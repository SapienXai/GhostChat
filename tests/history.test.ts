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

test('stale tabs preserve independent reactions and a terminal delivery receipt', async () => {
  const store = createHistoryStore()
  const origin = 'https://transaction-case.example'
  const item = message('race')
  const alice = { userId: 'alice', username: 'Alice', userAvatar: '' }
  const bob = { userId: 'bob', username: 'Bob', userAvatar: '' }
  await store(origin, { key, action: 'merge', entries: [item] })
  await Promise.all([
    store(origin, {
      key,
      action: 'merge',
      base: [item],
      entries: [{ ...item, likeUsers: [alice], delivery: 'acknowledged' }]
    }),
    store(origin, {
      key,
      action: 'merge',
      base: [item],
      entries: [{ ...item, likeUsers: [bob], delivery: 'unconfirmed' }]
    })
  ])
  const stored = (await store(origin, { key, action: 'get' }))?.entries[0]
  assert(stored?.type === 'normal')
  assert.deepEqual(stored.likeUsers.map((user) => user.userId).sort(), ['alice', 'bob'])
  assert.equal(stored.delivery, 'acknowledged')
  await store(origin, { key, action: 'merge', base: [{ ...item, likeUsers: [alice] }], entries: [item] })
  const updated = (await store(origin, { key, action: 'get' }))?.entries[0]
  assert(updated?.type === 'normal')
  assert.deepEqual(
    updated.likeUsers.map((user) => user.userId),
    ['bob']
  )
})

test('a failed initial or subsequent storage read never emits a missing value', async () => {
  const { firstValueFrom, of } = await import('rxjs')
  const { readStorage } = await import('../src/domain/modules/StorageEffect')
  let attempts = 0
  const result = await firstValueFrom(
    readStorage(
      async () => {
        attempts += 1
        if (attempts < 3) throw new DOMException('Temporary transaction failure', 'AbortError')
        return ['existing history']
      },
      () => of(0)
    )
  )
  assert.equal(attempts, 3)
  assert.deepEqual(result, ['existing history'])
})

test('an exhausted history read rejects without substituting an empty value', async () => {
  const { firstValueFrom, of } = await import('rxjs')
  const { readStorage } = await import('../src/domain/modules/StorageEffect')
  let attempts = 0
  await assert.rejects(
    firstValueFrom(
      readStorage(
        async () => {
          attempts += 1
          throw new Error('Background unavailable')
        },
        () => of(0),
        3
      )
    ),
    /Background unavailable/
  )
  assert.equal(attempts, 4)
})

test('legacy subdomain history projects to a unified room only in its original storage origin', async () => {
  const store = createHistoryStore()
  const origin = 'https://app.bookplace.app'
  const old = { ...message('private-legacy'), localRoomId: 'room:domain:app.bookplace.app' }
  const migrate = { key, action: 'migrate' as const, entries: [old] }
  const first = await store(origin, migrate)
  const second = await store(origin, migrate)
  assert.deepEqual(first, second)
  assert.equal(first?.entries[0]?.localRoomId, 'room:domain:bookplace.app')
  assert.equal(first?.entries[0]?.id, old.id)
  for (const other of ['https://bookplace.app', 'https://docs.bookplace.app', 'http://app.bookplace.app']) {
    assert.equal(await store(other, { key, action: 'get' }), undefined)
  }
})
