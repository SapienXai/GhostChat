import { expect, firefox } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const wxtRequire = createRequire(import.meta.resolve('wxt'))
const remoteUrl = new URL('./lib/firefox/remote.js', pathToFileURL(wxtRequire.resolve('web-ext-run')))
const { connectWithMaxRetries, findFreeTcpPort } = await import(remoteUrl.href)
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const archive = resolve(process.env.GHOSTCHAT_FIREFOX_ZIP ?? `.output/ghost-chat-${version}-firefox.zip`)
const profileRoot = await mkdtemp(join(tmpdir(), 'ghostchat-firefox-'))
const fixtures = []
const messaging = process.env.GHOSTCHAT_FIREFOX_MESSAGING === '1'
const runId = crypto.randomUUID().slice(0, 12)
const unified = process.env.GHOSTCHAT_FIREFOX_UNIFIED === '1'
const domain = unified ? `ghostchat-firefox-${runId}.net` : `firefox-${runId}.ghostchat-test.example`
const localBody = `Firefox local certification ${runId}`
const globalBody = `Firefox global certification ${runId}`

async function openFirefox(label) {
  const profile = join(profileRoot, label)
  const port = await findFreeTcpPort()
  const context = await firefox.launchPersistentContext(profile, {
    headless: true,
    args: ['-start-debugger-server', String(port)],
    firefoxUserPrefs: {
      'devtools.debugger.remote-enabled': true,
      'devtools.debugger.prompt-connection': false,
      'devtools.debugger.force-local': true
    }
  })
  const fixture = { context, remote: undefined, page: context.pages()[0] }
  fixtures.push(fixture)
  fixture.remote = await connectWithMaxRetries({ port, maxRetries: 30 })
  await fixture.remote.installTemporaryAddon(archive, false)
  await fixture.remote.getInstalledAddon('ghostchat@sapienx.app')
  const hostname = unified && label === 'b' ? `app.${domain}` : domain
  await context.route(`https://${hostname}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': "frame-src 'none'" },
      body: '<!doctype html><title>Firefox certification fixture</title><body>Firefox distribution test</body>'
    })
  )
  if (process.env.GHOSTCHAT_TEST_DEBUG)
    fixture.page.on('console', (message) => {
      if (['warning', 'error'].includes(message.type())) console.log(label, message.text())
    })
  await fixture.page.goto(`https://${hostname}/`)
  await fixture.page.getByRole('button', { name: 'Open GhostChat' }).click({ timeout: 10_000 })
  const joinButton = fixture.page.getByRole('button', { name: 'Join Local chat' })
  await expect(joinButton).toBeVisible()
  await expect(fixture.page.getByLabel('Display name')).not.toHaveValue('')
  await joinButton.click()
  await expect(joinButton).toHaveCount(0)
  await expect(fixture.page.getByRole('button', { name: 'Site signals' })).toBeVisible()
  await expect(fixture.page.getByRole('tab', { name: 'Website', exact: true })).toHaveAttribute('aria-selected', 'true')
  const panel = fixture.page.getByRole('region', { name: 'GhostChat panel' })
  const heightHandle = panel.getByRole('button', { name: 'Resize GhostChat height' })
  const height = (await panel.boundingBox()).height
  await expect(heightHandle).toHaveAttribute('data-edge', 'top')
  await heightHandle.press('ArrowDown')
  await expect.poll(async () => (await panel.boundingBox()).height).toBeCloseTo(height - 16, 0)
  await heightHandle.press('ArrowUp')
  await expect.poll(async () => (await panel.boundingBox()).height).toBeCloseTo(height, 0)
  const nearby = fixture.page.getByRole('tab', { name: 'Nearby', exact: true })
  await nearby.click()
  const widgetUrl = /^moz-extension:\/\/[^/]+\/nearby-widget\.html#widget=/
  await expect.poll(() => fixture.page.frame({ url: widgetUrl }) !== null).toBe(true)
  const frame = fixture.page.frame({ url: widgetUrl })
  await expect(frame.getByRole('heading', { name: 'Nearby', exact: true })).toBeVisible()
  const activeRooms = frame.getByRole('button', { name: 'Active rooms', exact: true })
  await expect(activeRooms).toBeVisible()
  if (label === 'a' && process.env.GHOSTCHAT_FIREFOX_ACTIVITY === '1') {
    await activeRooms.click()
    const rooms = frame.getByRole('list', { name: 'Rooms by recent activity' })
    await expect(rooms).toBeVisible({ timeout: 75_000 })
    console.log('FIREFOX_NEARBY_ACTIVITY', JSON.stringify(await rooms.getByRole('button').allTextContents()))
    await frame.getByRole('button', { name: 'Find a place', exact: true }).click()
  }
  await frame.getByRole('searchbox', { name: 'Find a place' }).fill('Istanbul')
  await frame.getByRole('button', { name: 'Istanbul, Türkiye' }).click()
  await expect(frame.getByRole('button', { name: 'Join Nearby' })).toBeDisabled()
  await fixture.page.getByRole('tab', { name: 'Website', exact: true }).click()
  await expect.poll(() => frame.isDetached()).toBe(true)
  return fixture
}

async function exchange(sender, receiver, body) {
  const textbox = sender.page.locator('ghost-chat textarea')
  await textbox.fill(body)
  await textbox.press('Enter')
  await expect(receiver.page.locator('[data-message-id]').getByText(body, { exact: true })).toHaveCount(1)
  await expect(
    sender.page.getByRole('img', { name: 'At least one peer accepted this message.', exact: true }).last()
  ).toBeVisible()
}

try {
  const a = await openFirefox('a')
  console.log(
    `Firefox ${a.context.browser()?.version() ?? ''}: GhostChat ${version} ZIP installed, inline Nearby and consent verified`
  )
  if (messaging) {
    const b = await openFirefox('b')
    await expect(a.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
    await exchange(a, b, localBody)
    await exchange(b, a, `${localBody} return`)
    for (const peer of [a, b]) {
      await peer.page.getByRole('tab', { name: 'Global', exact: true }).click()
      await peer.page.getByRole('button', { name: /^\d+ (?:person|people) here$/ }).click()
      await expect(peer.page.getByText('Simulated bots', { exact: true })).toBeVisible()
      await expect(peer.page.getByText('Simulated AI', { exact: true })).toBeVisible()
      await peer.page.keyboard.press('Escape')
      await peer.page.locator('ghost-chat textarea').focus()
    }
    await expect(b.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
    await exchange(b, a, globalBody)
    await exchange(a, b, `${globalBody} return`)
    await a.page.reload()
    const launcher = a.page.getByRole('button', { name: /^(?:Open|Close) GhostChat$/ })
    await launcher.waitFor()
    if ((await launcher.getAttribute('aria-expanded')) === 'false') await launcher.click()
    await expect(a.page.locator('[data-message-id]').getByText(localBody, { exact: true })).toHaveCount(1)
    await expect(a.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
    console.log(
      `Firefox setup, Local${unified ? ' (domain to subdomain)' : ''} and Global messaging, acknowledgements, simulated presence, reload history and rejoin passed.`
    )
  }
} finally {
  await Promise.all(
    fixtures.map(async ({ remote, context }) => {
      remote?.disconnect()
      await context.close()
    })
  )
  await rm(profileRoot, { force: true, recursive: true })
}
