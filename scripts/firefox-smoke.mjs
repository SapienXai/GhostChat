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
const archive = resolve(`.output/ghost-chat-${version}-firefox.zip`)
const profileRoot = await mkdtemp(join(tmpdir(), 'ghostchat-firefox-'))
const fixtures = []
const messaging = process.env.GHOSTCHAT_FIREFOX_MESSAGING === '1'
const domain = `firefox-${crypto.randomUUID().slice(0, 12)}.ghostchat-test.example`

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
  await context.route(`https://${domain}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Firefox certification fixture</title><body>Firefox distribution test</body>'
    })
  )
  if (process.env.GHOSTCHAT_TEST_DEBUG)
    fixture.page.on('console', (message) => {
      if (['warning', 'error'].includes(message.type())) console.log(label, message.text())
    })
  await fixture.page.goto(`https://${domain}/`)
  await fixture.page.getByRole('button', { name: 'Open GhostChat' }).click({ timeout: 10_000 })
  await expect(fixture.page.getByRole('button', { name: /^(?:Site signals|Signals \d+\/100)$/i })).toBeVisible()
  if (messaging) {
    await expect(fixture.page.getByRole('button', { name: 'Start chatting' })).toBeVisible()
    await expect(fixture.page.locator('ghost-chat img[alt="avatar"]').first()).toBeVisible()
    await fixture.page.getByRole('button', { name: 'Start chatting' }).click()
    await expect(fixture.page.getByRole('button', { name: 'Start chatting' })).toHaveCount(0)
  }
  return fixture
}

async function exchange(sender, receiver, body) {
  const textbox = sender.page.locator('ghost-chat textarea')
  await textbox.fill(body)
  await textbox.press('Enter')
  await expect(receiver.page.locator('[data-message-id]').getByText(body, { exact: true })).toHaveCount(1)
  await expect(sender.page.getByText('Received by a peer').last()).toBeVisible()
}

try {
  const a = await openFirefox('a')
  console.log(`Firefox ${a.context.browser()?.version() ?? ''}: GhostChat ${version} ZIP installed and opened`)
  if (messaging) {
    const b = await openFirefox('b')
    await expect(a.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
    await exchange(a, b, 'Firefox local certification message')
    for (const peer of [a, b]) {
      await peer.page.getByRole('switch', { name: /local and global/i }).click()
      await peer.page.getByRole('button', { name: /online/i }).focus()
      await expect(peer.page.getByText('Simulated bots', { exact: true })).toBeVisible()
      await expect(peer.page.getByText('Simulated AI', { exact: true })).toBeVisible()
      await peer.page.locator('ghost-chat textarea').focus()
    }
    await expect(b.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
    await exchange(b, a, 'Firefox global certification message')
    await a.page.reload()
    const launcher = a.page.getByRole('button', { name: /^(?:Open|Close) GhostChat$/ })
    await launcher.waitFor()
    if ((await launcher.getAttribute('aria-expanded')) === 'false') await launcher.click()
    await expect(
      a.page.locator('[data-message-id]').getByText('Firefox local certification message', { exact: true })
    ).toHaveCount(1)
    await expect(a.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
    console.log(
      'Firefox setup, Local and Global messaging, acknowledgements, simulated presence, reload history and rejoin passed.'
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
