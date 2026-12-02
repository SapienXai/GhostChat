import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { NEARBY_CHAT, NEARBY_PRESENCE, readNearby, signNearby } from '../src/domain/nearby/adapter'
import {
  ACTIVITY_WINDOW_SECONDS,
  activityPlaces,
  ActivitySample,
  selectActivityRelays
} from '../src/domain/nearby/activity'
import { selectNearbyRelays } from '../src/domain/nearby/directory'
import { isRegion, regionAt, regionCenter } from '../src/domain/nearby/region'
import { roomSecret } from '../src/domain/unified/protocol'

const now = 1_800_000_000
const secret = generateSecretKey()

test('coarse channel selection matches standard geohash boundaries', () => {
  assert.equal(regionAt(57.64911, 10.40744), 'u4pru')
  const { latitude, longitude } = regionCenter('u4pr')
  assert.equal(regionAt(latitude, longitude)?.slice(0, 4), 'u4pr')
  assert.equal(regionAt(91, 1), undefined)
  assert.equal(regionAt(1, Infinity), undefined)
  assert.deepEqual(['u4', 'u4pr', 'u4pru', 'u4p', 'u4pruy', 'U4', 'u.'].map(isRegion), [
    true,
    true,
    true,
    false,
    false,
    false,
    false
  ])
})

test('BitChat wire format uses signed public text and separate empty presence', () => {
  const event = signNearby('u4pr', secret, now, { text: 'Nearby test', name: 'Tester', manual: true })
  assert.equal(event.kind, NEARBY_CHAT)
  assert.deepEqual(event.tags, [
    ['g', 'u4pr'],
    ['n', 'Tester'],
    ['t', 'teleport']
  ])
  assert.deepEqual(readNearby(event, 'u4pr', now), {
    id: event.id,
    author: getPublicKey(secret),
    name: 'Tester',
    text: 'Nearby test',
    time: now * 1000,
    presence: false
  })
  const presence = signNearby('u4pr', secret, now)
  assert.equal(presence.kind, NEARBY_PRESENCE)
  assert.deepEqual(presence.tags, [['g', 'u4pr']])
  assert.equal(presence.content, '')
  assert.equal(readNearby(presence, 'u4pr', now)?.presence, true)
})

test('rejects forged signatures, replays, unrelated scopes and malformed tags', () => {
  const payload = { kind: NEARBY_CHAT, created_at: now, tags: [['g', 'u4pr']], content: 'hello' }
  const event = finalizeEvent(payload, secret)
  const forged = JSON.parse(JSON.stringify(event))
  assert.equal(readNearby({ ...forged, content: 'altered' }, 'u4pr', now), undefined)
  assert.equal(readNearby(forged, 'u4pr', now - 31), undefined)
  assert.equal(readNearby(forged, 'u4pr', now + 151), undefined)
  assert.equal(readNearby(forged, 'u4ps', now), undefined)
  assert.equal(readNearby(forged, 'u4', now), undefined)
  assert.equal(
    readNearby(
      finalizeEvent(
        {
          ...payload,
          tags: [
            ['g', 'u4pr'],
            ['g', 'u4ps']
          ]
        },
        secret
      ),
      'u4pr',
      now
    ),
    undefined
  )
  assert.equal(readNearby(finalizeEvent({ ...payload, kind: NEARBY_PRESENCE }, secret), 'u4pr', now), undefined)
  assert.equal(readNearby({ ...forged, tags: null }, 'u4pr', now), undefined)
  assert.equal(readNearby({ ...forged, sig: '0'.repeat(128) }, 'u4pr', now), undefined)
  assert.equal(readNearby(finalizeEvent({ ...payload, content: 'x'.repeat(1001) }, secret), 'u4pr', now), undefined)
})

test('Nearby signing identity separates geographic channels and encrypted rooms', async () => {
  const first = await roomSecret(secret, 'bitchat-nearby:u4pr')
  const same = await roomSecret(secret, 'bitchat-nearby:u4pr')
  assert.deepEqual(first, same)
  assert.notDeepEqual(first, await roomSecret(secret, 'bitchat-nearby:u4ps'))
  assert.notDeepEqual(first, await roomSecret(secret, 'u4pr'))
})

test('directory keeps nearby upstream overlap bounded and excludes private hosts', () => {
  const data = JSON.parse(readFileSync('public/nearby-relays.json', 'utf8'))
  const selected = selectNearbyRelays('umgh', data)
  assert.ok(selected.length >= 3 && selected.length <= 6)
  assert.equal(new Set(selected).size, selected.length)
  assert.deepEqual(
    selectNearbyRelays('umgh', [
      [
        ['127.0.0.1', 78, 15],
        ['a.example.com', 78, 15],
        ['a.example.com:5050', 78, 15]
      ]
    ]),
    ['wss://a.example.com']
  )
})

test('Nearby room discovery bounds relay coverage and samples only curated wide channels', () => {
  const directory = JSON.parse(readFileSync('public/nearby-relays.json', 'utf8'))
  const plan = selectActivityRelays(directory)
  assert.ok(plan.size <= 6 && plan.size > 1)
  const reached = new Set(Array.from(plan.values()).flat())
  assert.equal(activityPlaces.size, 8)
  assert.ok(reached.size >= 7)
  assert.ok(['6g', '9q', 'dr'].every((region) => reached.has(region)))
  for (const [url, regions] of plan) {
    assert.ok(regions.every((region) => region.length === 2 && selectNearbyRelays(region, directory).includes(url)))
  }
})

test('Nearby discovery prioritizes the approved metro and wide channels', () => {
  const directory = JSON.parse(readFileSync('public/nearby-relays.json', 'utf8'))
  const plan = selectActivityRelays(directory, 'sxp7')
  const regions = new Set(Array.from(plan.values()).flat())
  assert.ok(plan.size <= 6)
  assert.ok(regions.has('sxp7') && regions.has('sx'))
  assert.ok([...regions].every((region) => region.length === 2 || region === 'sxp7'))
})

test('Nearby activity ranks distinct chat writers above presence and ignores repeated or invalid events', () => {
  const sample = new ActivitySample()
  const subscribed = new Set(['6g', 'gc', 'dr'])
  const message = signNearby('6g', secret, now - 300, { text: 'Test', name: '', manual: true })
  sample.reach(['dr'])
  sample.observe(message, subscribed, now)
  sample.observe(message, subscribed, now)
  sample.observe(signNearby('6g', secret, now), subscribed, now)
  sample.observe(signNearby('gc', secret, now), subscribed, now)
  sample.observe(signNearby('gc', generateSecretKey(), now), subscribed, now)
  sample.observe(
    signNearby('gc', secret, now - ACTIVITY_WINDOW_SECONDS - 1, { text: 'Expired', name: '', manual: true }),
    subscribed,
    now
  )
  sample.observe({ ...message, content: 'Bad signature' }, subscribed, now)
  sample.observe(signNearby('6gk', secret, now), subscribed, now)
  assert.deepEqual(sample.snapshot('complete', now), {
    phase: 'complete',
    reached: 3,
    rooms: [
      { region: '6g', authors: 1, identities: 1 },
      { region: 'gc', authors: 0, identities: 2 }
    ]
  })
  sample.beginScan()
  assert.deepEqual(sample.snapshot('scanning', now + 301), {
    phase: 'scanning',
    reached: 0,
    rooms: [
      { region: 'gc', authors: 0, identities: 2 },
      { region: '6g', authors: 0, identities: 1 }
    ]
  })
  assert.deepEqual(sample.snapshot('complete', now + ACTIVITY_WINDOW_SECONDS + 1).rooms, [])
})
