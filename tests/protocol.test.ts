import test from 'node:test'
import assert from 'node:assert/strict'
import { createDomainRoomId, GLOBAL_LOBBY_ROOM_ID, parseRoomId, toTransportRoomId } from '../src/utils/roomRouting'
import { parseChatMessage, SendType } from '../src/domain/protocol/chat'
import { parseVirtualMessage } from '../src/domain/protocol/virtual'
import { withinWireLimit } from '../src/domain/protocol/limits'
import { parseWebUrl, safeMarkdownUrl, sharedSiteInfo } from '../src/utils/sharedSiteInfo'
import { createSimulatedPresenceState } from '../src/app/content/views/header/simulated-presence'
import { getRiskAssessment } from '../src/utils/getRiskAssessment'

const user = { id: 'message-1', userId: 'human-1', username: 'Ghost', userAvatar: '', peerId: 'peer-1' }

test('domain routes normalize hostnames and keep the lobby in a separate transport room', () => {
  const room = createDomainRoomId('WWW.Example.COM')
  assert.deepEqual(parseRoomId(room), { type: 'domain', hostname: 'example.com', roomId: 'room:domain:example.com' })
  assert.equal(parseRoomId('room:domain:'), null)
  assert.notEqual(toTransportRoomId(room), toTransportRoomId(GLOBAL_LOBBY_ROOM_ID))
})

test('registrable domains use ICANN and private suffixes and conservatively isolate special hosts', () => {
  for (const host of ['bookplace.app', 'WWW.BOOKPLACE.APP.', 'app.bookplace.app', 'docs.bookplace.app']) {
    assert.equal(createDomainRoomId(host), 'room:domain:bookplace.app')
  }
  assert.equal(createDomainRoomId('docs.example.co.uk'), 'room:domain:example.co.uk')
  assert.equal(createDomainRoomId('app.alice.github.io'), 'room:domain:alice.github.io')
  assert.notEqual(createDomainRoomId('alice.github.io'), createDomainRoomId('bob.github.io'))
  assert.equal(createDomainRoomId('docs.bücher.de'), createDomainRoomId('xn--bcher-kva.de'))
  assert.equal(createDomainRoomId('127.0.0.1'), 'room:domain:127.0.0.1')
  assert.equal(createDomainRoomId('[::1]'), 'room:domain:[::1]')
  assert.notEqual(createDomainRoomId('app.localhost'), createDomainRoomId('docs.localhost'))
  assert.notEqual(createDomainRoomId('foo.internal-zone'), createDomainRoomId('bar.internal-zone'))
  assert.equal(parseRoomId('room:domain:https://trusted.example@other.example'), null)
})

test('wire schemas reject malformed identities, oversized data and future timestamps', () => {
  const now = Date.now()
  const message = { type: SendType.Text, ...user, sendTime: now, body: 'hello', extra: 'page data' }
  assert.equal(parseChatMessage(message)?.username, 'Ghost')
  assert.equal('extra' in parseChatMessage(message)!, false)
  assert.equal(parseChatMessage({ ...message, userId: '' }), null)
  assert.equal(parseChatMessage({ ...message, body: 'x'.repeat(262145) }), null)
  assert.equal(parseChatMessage({ ...message, sendTime: now + 360000 }), null)
  assert.equal(withinWireLimit('😀'.repeat(65536)), true)
  assert.equal(withinWireLimit('😀'.repeat(65537)), false)
})

test('presence stats retain only site origin and reject invalid counters and timestamps', () => {
  const now = Date.now()
  const stats = {
    ...sharedSiteInfo('https://example.com'),
    origin: 'https://example.com/private?q=secret#fragment',
    description: 'private description',
    messages24h: 0,
    activeUsers: 2,
    lastActivityAt: 0
  }
  const packet = { type: 'SyncStats', ...user, sendTime: now, stats }
  const clean = parseVirtualMessage(packet)
  assert.equal(clean?.type, 'SyncStats')
  if (clean?.type === 'SyncStats') {
    assert.equal(clean.stats.origin, 'https://example.com')
    assert.equal(clean.stats.description, '')
    assert.equal(clean.stats.lastActivityAt, 0)
  }
  for (const patch of [{ activeUsers: 1001 }, { messages24h: -1 }, { lastActivityAt: now + 1 }]) {
    assert.equal(parseVirtualMessage({ ...packet, stats: { ...stats, ...patch } }), null)
  }
  assert.equal(parseVirtualMessage({ ...packet, sendTime: now - 100 * 60_000 }), null)
})

test('peer sharing and markdown apply explicit, different URL rules', () => {
  const source = sharedSiteInfo('https://example.com:8443/private?auth=secret#fragment')
  assert.equal(source.href, 'https://example.com:8443')
  assert.equal(source.title, 'example.com')
  assert.equal(parseWebUrl('https://user:secret@example.com/'), undefined)
  assert.equal(safeMarkdownUrl('javascript:void(0)', 'href'), '')
  assert.equal(safeMarkdownUrl('data:text/html,a', 'href'), '')
  assert.equal(safeMarkdownUrl('https://example.com/a', 'src'), '')
  assert.equal(safeMarkdownUrl('data:image/png;base64,dGVzdA==', 'src'), 'data:image/png;base64,dGVzdA==')
})

test('simulated bots and AI are deterministically reproducible and labeled', () => {
  const state = createSimulatedPresenceState(() => 0.65)
  assert.deepEqual(
    state,
    createSimulatedPresenceState(() => 0.65)
  )
  assert(state.global.botsOnline.length > 0 && state.global.aiOnline.length > 0)
  assert(state.global.botsOnline.every((item) => item.source === 'simulated' && item.type === 'bot'))
  assert(state.global.aiOnline.every((item) => item.source === 'simulated' && item.type === 'ai'))
})

test('HTTPS, a recognized domain and page-declared wallet/contract are contextual signals', () => {
  const common = {
    siteInfo: sharedSiteInfo('https://app.uniswap.org'),
    web3: {
      isWeb3Site: true,
      platform: 'dex' as const,
      contractAddress: '0x0000000000000000000000000000000000000000'
    },
    walletInfo: { isDetected: true, provider: 'ethereum' as const }
  }
  const results = getRiskAssessment(common)
  assert.equal(results.level, 'UNKNOWN')
  assert(results.reasons.every((reason) => reason.impact === 0))
  const suspicious = getRiskAssessment({ ...common, siteInfo: sharedSiteInfo('http://claim-bonus.xyz') })
  assert.equal(suspicious.level, 'HIGH')
})

test('site ranking drops stale reports and orders tied results deterministically', async () => {
  const { getSiteStats } = await import('../src/domain/protocol/siteStats')
  const now = Date.now()
  const sample = (host: string, sendTime: number) => ({
    ...sharedSiteInfo('https://' + host),
    peerId: host,
    sendTime,
    messages24h: 0,
    activeUsers: 1,
    lastActivityAt: 0
  })
  const results = getSiteStats(
    {
      z: { z: sample('z.com', now) },
      a: { a: sample('a.com', now) },
      quiet: { quiet: sample('quiet.com', now - 91 * 60_000) }
    },
    now
  )
  assert.deepEqual(
    results.map(({ hostname, lastActivityAt }) => [hostname, lastActivityAt]),
    [
      ['a.com', 0],
      ['z.com', 0]
    ]
  )
})
