import assert from 'node:assert/strict'
import test from 'node:test'
import { parse } from 'tldts'
import { FIXTURE_MARKER, FIXTURE_TITLE, testRoom } from '../tools/physical-acceptance/runner/room.js'
import { installProbe } from '../tools/physical-acceptance/runner/probe.js'

const invite = 'ed7795320a73a95f821b519d14c2395f'
const anotherInvite = 'f74f90f710563824563f86a11cdea21d'
const siteRoom = (url) => parse(url, { allowPrivateDomains: true }).domain

test('invitation hosts isolate Website rooms at the registrable domain boundary', () => {
  const apex = testRoom(invite, 'apex')
  const subdomain = testRoom(invite, 'subdomain')
  assert.equal(siteRoom(apex.url), apex.domain)
  assert.equal(siteRoom(subdomain.url), apex.domain)
  assert.notEqual(siteRoom(testRoom(invite, 'isolated').url), apex.domain)
  assert.notEqual(siteRoom(testRoom(anotherInvite, 'apex').url), apex.domain)
  assert.notEqual(siteRoom('https://example.net/' + invite), apex.domain)
  assert.throws(() => testRoom('https://example.net/', 'apex'))
  assert.throws(() => testRoom(invite, 'global'))
})

function fixture(context) {
  const room = testRoom(invite, 'subdomain')
  const fixture = {
    url: room.url,
    domain: room.domain,
    tag: '0123456789abcdef',
    title: FIXTURE_TITLE,
    marker: FIXTURE_MARKER
  }
  const page = { href: room.url, topLevel: true, title: fixture.title, tag: fixture.tag }
  const composer = {
    label: `Message to ${room.domain}`,
    value: '',
    focus: () => {
      shadow.activeElement = composer
    },
    getClientRects: () => [{}]
  }
  const shadow = {
    activeElement: undefined,
    querySelector: (selector) => (selector === `textarea[aria-label="${composer.label}"]` ? composer : null),
    querySelectorAll: () => []
  }
  const window = {
    get top() {
      return page.topLevel ? window : {}
    }
  }
  const document = {
    get title() {
      return page.title
    },
    querySelector(selector) {
      if (selector === 'ghost-chat') return { shadowRoot: shadow }
      if (selector === `meta[name="${fixture.marker}"]`) return { content: page.tag }
      return null
    }
  }
  const location = {
    get href() {
      return page.href
    }
  }
  for (const [key, value] of Object.entries({ window, document, location })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    context.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  return { window, page, fixture, composer, shadow }
}

test('probe requires the exact top-level synthetic page and local marker', (context) => {
  const { page, fixture: probeConfig } = fixture(context)
  page.href += '/other-page'
  assert.equal(installProbe(probeConfig), false)
  page.href = probeConfig.url
  page.tag = 'unrecognized'
  assert.equal(installProbe(probeConfig), false)
  page.tag = probeConfig.tag
  page.topLevel = false
  assert.equal(installProbe(probeConfig), false)
  page.topLevel = true
  assert.equal(installProbe(probeConfig), true)
})

test('automation refuses Global, another Website room, changed focus and unplanned text', (context) => {
  const { window, page, fixture: probeConfig, composer, shadow } = fixture(context)
  assert.equal(installProbe(probeConfig), true)
  const probe = window.ghostChatAcceptanceProbe
  assert.equal(probe.prepare(), true)
  const text = `GC-${probeConfig.tag}-A-01`
  assert.equal(probe.canSend(text), false)
  composer.value = text
  assert.equal(probe.canSend(text), true)
  assert.equal(probe.canSend('ordinary message'), false)
  shadow.activeElement = null
  assert.equal(probe.canSend(text), false)
  shadow.activeElement = composer
  composer.label = 'Message to Global lobby'
  assert.equal(probe.canSend(text), false)
  composer.label = 'Message to example.com'
  assert.equal(probe.canSend(text), false)
  composer.label = `Message to ${probeConfig.domain}`
  page.href += '#unapproved'
  assert.equal(probe.canSend(text), false)
})
