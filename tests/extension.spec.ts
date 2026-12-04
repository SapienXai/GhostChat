import { test, expect, chromium } from '@playwright/test'
import type { Browser } from 'wxt/browser'
import type { BrowserContext, CDPSession, Frame, Locator, Page } from '@playwright/test'
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { generateSecretKey } from 'nostr-tools/pure'
import { NEARBY_CHAT, NEARBY_PRESENCE, signNearby } from '../src/domain/nearby/adapter'
import { fixtureUsesPackagedSignaling, startSignaling } from './signaling-fixture'

const extension = resolve(process.env.GHOSTCHAT_EXTENSION_DIR ?? '.output/e2e/chrome-mv3')
const port = Number(process.env.GHOSTCHAT_TEST_PORT ?? 39421)
const baseline = process.env.GHOSTCHAT_MEASURE === 'baseline'
const benchmark = process.env.GHOSTCHAT_MEASURE === 'benchmark'

async function workerSourceHash(context: BrowserContext, workerUrl: string) {
  const devtools = await context.browser()!.newBrowserCDPSession()
  try {
    const { targetInfos } = await devtools.send('Target.getTargets')
    const target = targetInfos.find(({ type, url }) => type === 'service_worker' && url === workerUrl)
    if (!target) throw new Error('Expected extension worker target')
    const { sessionId } = await devtools.send('Target.attachToTarget', { targetId: target.targetId, flatten: false })
    const hash = new Promise<string>((resolveHash, reject) => {
      devtools.on('Target.receivedMessageFromTarget', async (event) => {
        if (event.sessionId !== sessionId) return
        const { id, method, params, result, error } = JSON.parse(event.message)
        if (error) reject(new Error(error.message))
        if (id === 2) resolveHash(createHash('sha256').update(result.scriptSource).digest('hex'))
        if (method === 'Debugger.scriptParsed' && params.url === workerUrl) {
          await devtools
            .send('Target.sendMessageToTarget', {
              sessionId,
              message: JSON.stringify({
                id: 2,
                method: 'Debugger.getScriptSource',
                params: { scriptId: params.scriptId }
              })
            })
            .catch(reject)
        }
      })
    })
    await devtools.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({ id: 1, method: 'Debugger.enable' })
    })
    return await hash
  } finally {
    await devtools.detach()
  }
}

async function openProfile(
  name: string,
  settings: {
    directory?: string
    package?: string
    seed?: boolean
    verifyWorker?: boolean
    bfcache?: boolean
    reduceMotion?: boolean
    hasTouch?: boolean
    blockedHosts?: string[]
    recordVideo?: string
  } = {}
) {
  const profile = settings.directory ?? (await mkdtemp(join(tmpdir(), 'ghostchat-e2e-')))
  const packagePath = settings.package ?? extension
  let context: BrowserContext | undefined
  const native = process.env.GHOSTCHAT_NATIVE_BROWSER
  try {
    const fixtureArgs: string[] = []
    if (fixtureUsesPackagedSignaling()) {
      const cert = process.env.GHOSTCHAT_FIXTURE_TLS_CERT
      if (!cert) throw new Error('Packaged signaling fixture requires a certificate')
      const publicKey = new X509Certificate(await readFile(cert)).publicKey.export({ type: 'spki', format: 'der' })
      fixtureArgs.push(
        `--host-resolver-rules=MAP 0.artico.dev 127.0.0.1:${port}`,
        `--ignore-certificate-errors-spki-list=${createHash('sha256').update(publicKey).digest('base64')}`,
        '--no-proxy-server'
      )
    }
    const ignoreDefaultArgs = [
      ...(native ? ['--disable-extensions'] : []),
      ...(settings.bfcache
        ? [
            '--disable-back-forward-cache',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows'
          ]
        : [])
    ]
    context = await chromium.launchPersistentContext(profile, {
      channel: native === 'chrome' ? 'chrome' : native === 'edge' ? 'msedge' : 'chromium',
      // Edge needs its minimal native startup flags for the widget to initialize in these profiles.
      ignoreDefaultArgs: native === 'edge' ? true : ignoreDefaultArgs,
      executablePath: process.env.GHOSTCHAT_CHROMIUM_PATH,
      headless: true,
      hasTouch: settings.hasTouch,
      reducedMotion: settings.reduceMotion ? 'reduce' : undefined,
      viewport: { width: 1120, height: 800 },
      recordVideo: settings.recordVideo ? { dir: settings.recordVideo, size: { width: 480, height: 800 } } : undefined,
      args: [
        ...fixtureArgs,
        ...(settings.blockedHosts?.length
          ? [`--host-resolver-rules=${settings.blockedHosts.map((host) => `MAP ${host} ~NOTFOUND`).join(', ')}`]
          : []),
        ...(native === 'edge'
          ? [
              `--user-data-dir=${profile}`,
              `--load-extension=${packagePath}`,
              '--remote-debugging-pipe',
              '--no-first-run',
              '--headless=new',
              'about:blank'
            ]
          : native
            ? ['--enable-unsafe-extension-debugging']
            : [`--disable-extensions-except=${packagePath}`, `--load-extension=${packagePath}`]),
        ...(!fixtureUsesPackagedSignaling() && (baseline || benchmark || process.env.GHOSTCHAT_MEASURE === 'live')
          ? []
          : ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'])
      ]
    })
    let installedId: string | undefined
    if (native === 'chrome') {
      const browser = context.browser()
      if (!browser) throw new Error('Native browser debugging session unavailable')
      const cdp = await browser.newBrowserCDPSession()
      const installed = await cdp.send('Extensions.loadUnpacked', { path: packagePath })
      installedId = installed.id
      await cdp.detach()
    }
    if (native) console.log(`Native ${native} binary: ${context.browser()?.version()}`)
    const manifest = JSON.parse(await readFile(join(packagePath, 'manifest.json'), 'utf8'))
    const expectedWorker = (worker: { url(): string }) => {
      const url = new URL(worker.url())
      return (
        url.protocol === 'chrome-extension:' &&
        (!installedId || url.hostname === installedId) &&
        url.pathname === `/${manifest.background.service_worker}`
      )
    }
    const worker =
      context.serviceWorkers().find(expectedWorker) ??
      (await context.waitForEvent('serviceworker', { predicate: expectedWorker, timeout: 15_000 }))
    if (settings.verifyWorker || process.env.GHOSTCHAT_DEBUG_WORKER === '1') {
      const disk = await readFile(join(packagePath, new URL(worker.url()).pathname))
      const expected = createHash('sha256').update(disk).digest('hex')
      const running = await workerSourceHash(context, worker.url())
      const workerVersion = await worker.evaluate(() => {
        const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
        return chrome.runtime.getManifest().version
      })
      console.log('worker package verification', { name, workerVersion, expected, running })
      if (settings.verifyWorker) {
        expect(workerVersion).toBe(manifest.version)
        expect(running).toBe(expected)
      }
    }
    const extensionUrl = new URL(worker.url()).origin
    // URL.origin is opaque for the chrome-extension scheme in Node.
    const options = context.pages()[0] ?? (await context.newPage())
    await options.goto(internalOptions(worker.url(), extensionUrl))
    if (native === 'edge') {
      expect(await options.evaluate(() => navigator.userAgent)).toContain('Edg/')
    }
    if (settings.seed !== false)
      await options.evaluate(async (name) => {
        const extensionApi = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
        await extensionApi.storage.sync.set({
          GHOST_CHAT_USER_INFO: {
            id: name,
            name,
            createTime: Date.now(),
            avatar: '',
            themeMode: 'light',
            danmakuEnabled: false,
            notificationEnabled: false,
            notificationType: 'at'
          }
        })
      }, name)
    if (process.env.GHOSTCHAT_TURN_FILE) {
      const turn = JSON.parse(await readFile(process.env.GHOSTCHAT_TURN_FILE, 'utf8'))
      await options.evaluate(async (value) => {
        const extensionApi = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
        await extensionApi.storage.local.set({ 'ghostchat.turn.v1': value })
      }, turn)
    }
    await context.route('https://*.ghostchat-test.example/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Private document label</title><meta name="description" content="Private metadata"><body>GhostChat test page</body>'
      })
    )
    const page = await context.newPage()
    if (process.env.GHOSTCHAT_TEST_DEBUG) {
      page.on('console', (msg) => {
        if (['error', 'warning'].includes(msg.type())) console.log(name, msg.text())
      })
      page.on('websocket', (ws) => {
        ws.on('socketerror', (error) => console.log(name, ws.url(), error))
      })
      page.on('pageerror', (error) => console.log(name, error.message))
    }
    return {
      page,
      options,
      context,
      worker,
      extensionId: new URL(worker.url()).hostname,
      close: async () => {
        if (native === 'edge') {
          await Promise.allSettled(context?.pages().map((page) => page.close()) ?? [])
        }
        await context?.close()
        if (!settings.directory) await rm(profile, { force: true, recursive: true })
      }
    }
  } catch (error) {
    await context?.close()
    if (!settings.directory) await rm(profile, { force: true, recursive: true })
    throw error
  }
}

function internalOptions(workerUrl: string, origin: string) {
  return origin === 'null' ? new URL('/options.html', workerUrl).href : `${origin}/options.html`
}

function scopeControl(page: Page) {
  const legacy = page.getByRole('switch', { name: /local and global/i })
  const tab = (scope: 'Global' | 'Website') => page.getByRole('tab', { name: scope, exact: true })
  const selected = async () => {
    if (await legacy.count()) return (await legacy.getAttribute('aria-checked')) === 'true'
    return (await page.locator('ghost-chat textarea').first().getAttribute('aria-label')) === 'Message to Global lobby'
  }
  const target = async () => ((await legacy.count()) ? legacy : tab((await selected()) ? 'Website' : 'Global'))
  return {
    click: async () => (await target()).click(),
    press: async (key: string) => (await target()).press(key),
    isGlobal: selected,
    locator: legacy.or(tab('Global')).first()
  }
}

async function expectGlobalScope(page: Page, checked: boolean) {
  await expect.poll(() => scopeControl(page).isGlobal()).toBe(checked)
}

async function openWidget(page: Page, hostname: string) {
  return await openWidgetAt(page, `${hostname}.ghostchat-test.example`)
}

async function openWidgetAt(page: Page, hostname: string) {
  const started = performance.now()
  await page.goto(`https://${hostname}/private?session=fixture-secret#private-fragment`)
  const launcher = page.locator('ghost-chat button[data-ghostchat-launcher], ghost-chat button:has(video)')
  await launcher.waitFor()
  if (!(await page.locator('ghost-chat textarea').isVisible())) await launcher.click()
  await expect(page.locator('ghost-chat textarea')).toBeVisible()
  return performance.now() - started
}

function peerAcknowledgement(parent: Page | Locator) {
  return parent
    .getByRole('img', { name: 'At least one peer accepted this message.', exact: true })
    .or(parent.getByText('Received by a peer', { exact: true }))
}

async function sendText(page: Page, message: string) {
  const composer = page.locator('ghost-chat textarea')
  await composer.fill(message)
  await composer.press('Enter')
}

type StoredMessage = {
  body: string
  receiveTime?: number
  fromInfo?: { origin?: string }
  likeUsers?: { userId: string }[]
  atUsers?: { userId: string }[]
  reply?: { userId: string }
}
type StoredHistory = { entries: StoredMessage[]; migrated: boolean }

async function historyRecord(options: Page, hostname: string, key: string) {
  return await options.evaluate(
    async ({ hostname, key }) => {
      return await new Promise<StoredHistory | null>((resolve) => {
        const open = indexedDB.open('ghostchat')
        open.onupgradeneeded = () => open.transaction?.abort()
        open.onerror = () => resolve(null)
        open.onsuccess = () => {
          const db = open.result
          if (!db.objectStoreNames.contains('history-v1')) {
            db.close()
            resolve(null)
            return
          }
          const request = db
            .transaction('history-v1')
            .objectStore('history-v1')
            .get(`https://${hostname}.ghostchat-test.example:${key}`)
          request.onsuccess = () => {
            resolve(request.result ?? null)
            db.close()
          }
          request.onerror = () => {
            db.close()
            resolve(null)
          }
        }
      })
    },
    { hostname, key }
  )
}

async function historyRecords(options: Page, hostname: string, key: string) {
  return (await historyRecord(options, hostname, key))?.entries ?? []
}

async function messagesInStorage(options: Page, hostname: string, key: string) {
  return (await historyRecords(options, hostname, key)).map(({ body }) => body)
}

test('the chat composer fits a narrow panel on sites with a long hostname', async () => {
  const profile = await openProfile('narrow-widget')
  const hostname = 'long-origin-label-used-to-test-the-ghostchat-composer'
  await profile.context.route(`https://${hostname}.ghostchat-test.example/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><style>body{font:36px serif} button,textarea{font:inherit;border:7px solid red}</style>'
    })
  )

  try {
    await profile.page.setViewportSize({ width: 480, height: 760 })
    await openWidget(profile.page, hostname)
    const composer = profile.page.locator('ghost-chat textarea')
    const siteName = profile.page.getByRole('button', { name: `${hostname}.ghostchat-test.example`, exact: true })
    for (const width of [480, 1120, 320, 480]) {
      await profile.page.setViewportSize({ width, height: 760 })
      await siteName.focus()
      await expect(siteName).toBeInViewport({ ratio: 0.99 })
      await expect
        .poll(() =>
          composer.evaluate((element) => {
            const panel = element.closest<HTMLElement>('[data-ghostchat-panel], .fixed.grid')
            if (!panel) throw new Error('Chat panel missing')
            const controls = element.getBoundingClientRect()
            const container = panel.getBoundingClientRect()
            return (
              controls.width > 0 &&
              panel.scrollLeft === 0 &&
              container.left >= 0 &&
              container.right <= window.innerWidth &&
              controls.left >= container.left &&
              controls.right <= container.right
            )
          })
        )
        .toBe(true)
    }
    const height = async () => (await composer.boundingBox())!.height
    const initialHeight = await height()
    expect(initialHeight).toBeLessThan(45)
    await composer.fill('First line\nSecond line\nThird line')
    await expect.poll(height).toBeGreaterThan(initialHeight + 30)
    await composer.fill(Array.from({ length: 12 }, (_, index) => `Line ${index + 1}`).join('\n'))
    expect(await height()).toBeLessThanOrEqual(112)
    await expect.poll(() => composer.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await composer.fill('')
    await expect.poll(height).toBe(initialHeight)

    const roomOptions = profile.page.getByRole('button', { name: 'Room options' })
    await roomOptions.focus()
    await roomOptions.press('ArrowDown')
    const settings = profile.page.getByRole('menuitem', { name: 'Settings' })
    await expect(settings).toBeFocused()
    await settings.press('Escape')
    await expect(roomOptions).toBeFocused()

    const launcher = profile.page.getByRole('button', { name: 'Close GhostChat' })
    const sendButton = profile.page.getByRole('button', { name: 'Send', exact: true })
    expect((await sendButton.boundingBox())!.y + (await sendButton.boundingBox())!.height).toBeLessThan(
      (await launcher.boundingBox())!.y
    )
    await composer.fill('Narrow viewport pointer send')
    await sendButton.click()
    await expect(profile.page.locator('[data-message-id]').getByText('Narrow viewport pointer send')).toHaveCount(1)
    await sendText(profile.page, 'Narrow viewport keyboard send')
    await expect(profile.page.locator('[data-message-id]').getByText('Narrow viewport keyboard send')).toHaveCount(1)
    await expect(
      profile.page
        .locator('[data-message-id][data-message-group-start="false"]')
        .getByText('Narrow viewport keyboard send')
    ).toHaveCount(1)
  } finally {
    await profile.close()
  }
})

test('first run reaches Local chat and keeps the Local and Global drafts separate', async () => {
  const signaling = await startSignaling(port)
  const profile = await openProfile('first-run', { seed: false })
  try {
    await profile.page.setViewportSize({ width: 390, height: 720 })
    await profile.page.goto('https://new-reader.ghostchat-test.example/')
    await profile.page.getByRole('button', { name: 'Open GhostChat', exact: true }).click()
    await expect(profile.page.getByRole('heading', { name: 'Chat on this site' })).toBeVisible()
    const name = profile.page.getByRole('textbox', { name: 'Display name' })
    await expect(name).not.toHaveValue('')
    await profile.page.getByRole('button', { name: 'Randomize name and avatar' }).click()
    await name.fill('First Reader')
    await profile.page.getByRole('button', { name: 'Join Local chat' }).click()
    const chat = profile.page.getByRole('tab', { name: /^(?:Chat|Website)$/ })
    const discover = profile.page.getByRole('tab', { name: 'Discover' })
    await expect(chat).toHaveAttribute('aria-selected', 'true')
    await expect(profile.page.getByText(/^(?:Waiting for peers|P2P Waiting Peer)$/)).toBeVisible()
    await expect(profile.page.getByRole('heading', { name: 'It’s quiet here' })).toBeVisible()
    await profile.page.getByRole('button', { name: 'Write a message' }).click()
    const local = profile.page.getByRole('textbox', { name: 'Message to new-reader.ghostchat-test.example' })
    await expect(local).toBeFocused()
    await local.fill('Local draft only')
    await local.press('End')
    await local.press('Shift+Enter')
    await expect(local).toHaveValue('Local draft only\n')
    await local.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, composed: true })
    await expect(profile.page.locator('[data-message-id]')).toHaveCount(0)
    await local.fill('Local draft only')
    const scope = scopeControl(profile.page)
    await scope.click()
    const global = profile.page.getByRole('textbox', { name: 'Message to Global lobby' })
    await expect(global).toHaveValue('')
    await global.fill('Global draft only')
    await scope.click()
    await expect(local).toHaveValue('Local draft only')
    await chat.press('End')
    await expect(discover).toBeFocused()
    await expect(discover).toHaveAttribute('aria-selected', 'true')
    await expect(profile.page.getByRole('heading', { name: 'Suggested rooms' })).toBeVisible()
    await expect(local).toBeHidden()
    await discover.press('Home')
    await expect(local).toHaveValue('Local draft only')
    await profile.page.getByRole('button', { name: 'Close GhostChat' }).click()
    await profile.page.getByRole('button', { name: 'Open GhostChat', exact: true }).click()
    await expect(local).toHaveValue('Local draft only')
    await local.press('Enter')
    await expect(profile.page.locator('[data-message-id]').getByText('Local draft only')).toHaveCount(1)
    await scope.click()
    await expect(global).toHaveValue('Global draft only')
    await expect(profile.page.locator('[data-message-id]').getByText('Local draft only')).toHaveCount(0)
    await profile.page.reload()
    await expect(profile.page.getByRole('button', { name: 'Join Local chat' })).toHaveCount(0)
    await expect(profile.page.locator('[data-message-id]').getByText('Local draft only')).toHaveCount(1)
    const preferences = await profile.options.evaluate(async () => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
      const stored = (await chrome.storage.sync.get('GHOST_CHAT_USER_INFO')).GHOST_CHAT_USER_INFO
      return { name: stored?.name, shareDomainActivity: stored?.shareDomainActivity }
    })
    expect(preferences).toEqual({ name: 'First Reader', shareDomainActivity: false })
  } finally {
    await profile.close()
    await signaling.close()
  }
})

test('Discover shows packaged icons and features CoinCollect in all three lists', async () => {
  test.skip(baseline, 'Older package does not include project icons')
  const profile = await openProfile('discover-icons')
  try {
    await profile.page.setViewportSize({ width: 390, height: 720 })
    await openWidget(profile.page, 'discover-icons')
    await profile.page.getByRole('tab', { name: 'Discover' }).click()
    const panel = profile.page.getByRole('tabpanel', { name: 'Discover' })
    const suggestions = panel.getByRole('region', { name: 'Suggested rooms' }).getByRole('button')
    const coinIcon = /\/project-icons\/coincollect\.app\.webp$/

    await expect(suggestions.first()).toContainText('Featured by GhostChat')
    await expect(suggestions.first().locator('img')).toHaveAttribute('src', coinIcon)
    await expect(suggestions.nth(1)).toContainText('QuestLayer')
    await expect(suggestions.nth(1).locator('img')).toHaveAttribute('src', /project-icons\/questlayer\.app\.webp$/)
    await expect(suggestions.locator('img')).toHaveCount(3)

    for (const mode of ['Trending', 'New & Rising']) {
      await panel.getByRole('button', { name: mode, exact: true }).click()
      const projects = panel.getByRole('listitem')
      const featured = projects.first()
      await expect(featured.getByText('Featured', { exact: true })).toBeVisible()
      await expect(featured.locator('img')).toHaveAttribute('src', coinIcon)
      await expect(featured.getByRole('link', { name: 'Visit CoinCollect in a new tab' })).toHaveAttribute(
        'href',
        'https://coincollect.app'
      )
      await expect(projects.nth(1).getByRole('link', { name: 'Visit QuestLayer in a new tab' })).toHaveAttribute(
        'href',
        'https://questlayer.app'
      )
      await expect(projects.nth(2).getByText('1', { exact: true })).toBeVisible()
      await expect(projects.locator('img')).toHaveCount(12)
    }
  } finally {
    await profile.close()
  }
})

test('reading older chat keeps scroll position until Latest messages is chosen', async () => {
  test.setTimeout(60_000)
  const signaling = await startSignaling(port)
  const reader = await openProfile('history-reader')
  const writer = await openProfile('history-writer')
  try {
    await Promise.all([openWidget(reader.page, 'reading-history'), openWidget(writer.page, 'reading-history')])
    await expect(reader.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
    for (let message = 1; message <= 12; message++) {
      await sendText(writer.page, `Reading position message ${message}`)
    }
    await expect(reader.page.getByText('Reading position message 12', { exact: true })).toHaveCount(1)
    const history = reader.page.getByRole('region', { name: 'Chat history' })
    await history.evaluate((scroller) => scroller.scrollTo(0, 0))
    const latest = reader.page.getByRole('button', { name: 'Latest messages' })
    await expect(latest).toBeVisible()
    await sendText(writer.page, 'Still reading older messages')
    await expect(reader.page.getByText('Still reading older messages', { exact: true })).toHaveCount(1)
    expect(await history.evaluate((scroller) => scroller.scrollTop)).toBeLessThan(72)
    await latest.click()
    await expect(latest).toHaveCount(0)
    await expect(history).toBeFocused()
    await expect(reader.page.getByText('Still reading older messages', { exact: true })).toBeInViewport()
  } finally {
    await Promise.all([reader.close(), writer.close()])
    await signaling.close()
  }
})

test('packaged widget startup and resource sample', async () => {
  const signaling = baseline || benchmark ? undefined : await startSignaling(port)
  const user = await openProfile('measure-user')
  try {
    const session = await user.context.newCDPSession(user.page)
    await session.send('Performance.enable')
    const startupMs = await openWidget(user.page, 'measure')
    const before = await session.send('Performance.getMetrics')
    await user.page.waitForTimeout(1500)
    const after = await session.send('Performance.getMetrics')
    const metric = (data: typeof after, name: string) => data.metrics.find((item) => item.name === name)?.value ?? 0
    console.log(
      JSON.stringify({
        startupMs: Math.round(startupMs),
        jsHeapBytes: metric(after, 'JSHeapUsedSize'),
        taskMsOver1500: Math.round(1000 * (metric(after, 'TaskDuration') - metric(before, 'TaskDuration')))
      })
    )
    if (!baseline) {
      await expect(user.page.getByRole('button', { name: 'Site signals', exact: true })).toBeVisible()
      if (!benchmark) {
        for (const scope of ['Local', 'Global']) {
          if (scope === 'Global') await scopeControl(user.page).click()
          await user.page.getByRole('button', { name: /^\d+ (?:person|people) here$/ }).click()
          await expect(user.page.getByText('Simulated bots', { exact: true })).toBeVisible()
          await expect(user.page.getByText('Simulated AI', { exact: true })).toBeVisible()
          await user.page.keyboard.press('Escape')
          await user.page.locator('ghost-chat textarea').focus()
        }
      }
    }
  } finally {
    await user.close()
    await signaling?.close()
  }
})

test('independent profiles exchange 100 messages with WebRTC, isolate domain rooms, and reconnect', async () => {
  test.skip(baseline, '0.6.4 comparison measures startup')
  test.setTimeout(120_000)
  const signaling = await startSignaling(port)
  const a = await openProfile('gc-alice')
  const b = await openProfile('gc-bob')
  const localKey = 'GHOST_CHAT_MESSAGE_LIST'
  const globalKey = 'GHOST_CHAT_GLOBAL_MESSAGE_LIST'
  try {
    const started = performance.now()
    await Promise.all([openWidget(a.page, 'room-a'), openWidget(b.page, 'room-a')])
    if (process.env.GHOSTCHAT_TEST_DEBUG)
      console.log('signaling sockets', signaling.io.of('/').sockets.size, signaling.joined)
    await expect(a.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
    await expect(b.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
    console.log(`Both profiles P2P Ready after ${Math.round(performance.now() - started)} ms`)
    for (let index = 0; index < 50; index++) {
      await Promise.all([sendText(a.page, `alice-${index}`), sendText(b.page, `bob-${index}`)])
    }
    const expected = Array.from({ length: 50 }, (_, index) => [`alice-${index}`, `bob-${index}`])
      .flat()
      .sort()
    for (const profile of [a, b]) {
      await expect
        .poll(
          async () =>
            (await messagesInStorage(profile.options, 'room-a', localKey))
              .filter((body) => /^(?:alice|bob)-\d+$/.test(body))
              .sort(),
          { timeout: 20_000 }
        )
        .toEqual(expected)
    }
    await expect(peerAcknowledgement(a.page).last()).toBeVisible()
    expect((await messagesInStorage(b.options, 'room-a', globalKey)).some((body) => body === 'alice-49')).toBe(false)

    await b.page.reload()
    await expect(b.page.getByText('alice-49', { exact: true })).toBeVisible({ timeout: 15_000 })
    await openWidget(b.page, 'room-b')
    await sendText(b.page, 'only-in-room-b')
    await expect.poll(async () => await messagesInStorage(b.options, 'room-b', localKey)).toContain('only-in-room-b')
    expect(await messagesInStorage(a.options, 'room-a', localKey)).not.toContain('only-in-room-b')

    for (const page of [a.page, b.page]) {
      await scopeControl(page).click()
    }
    await Promise.all(
      [a.page, b.page].map((page) =>
        expect(page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
      )
    )
    await sendText(a.page, 'explicit-global')
    await expect
      .poll(async () => await messagesInStorage(b.options, 'room-b', globalKey), { timeout: 10_000 })
      .toContain('explicit-global')
    const noOrigin = (await historyRecords(b.options, 'room-b', globalKey)).find(
      ({ body }) => body === 'explicit-global'
    )
    expect(noOrigin?.fromInfo?.origin ?? '').toBe('')

    for (let retry = 0; retry < 2; retry++) {
      for (const socket of signaling.io.of('/').sockets.values()) socket.conn.close()
      await expect.poll(() => signaling.io.of('/').sockets.size, { timeout: 15_000 }).toBe(2)
      await Promise.all(
        [a.page, b.page].map((page) =>
          expect(page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
        )
      )
      await sendText(b.page, `reconnected-${retry}`)
      await expect
        .poll(async () => await messagesInStorage(a.options, 'room-a', globalKey), { timeout: 15_000 })
        .toContain(`reconnected-${retry}`)
    }
    await a.context.setOffline(true)
    await expect(a.page.getByText('Offline', { exact: true })).toBeVisible()
    await a.context.setOffline(false)
    await expect(a.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
    const afterOffline = 'reconnected after browser offline'
    await sendText(a.page, afterOffline)
    await expect(b.page.locator('[data-message-id]').getByText(afterOffline, { exact: true })).toHaveCount(1)
    await expect(
      peerAcknowledgement(a.page.locator('[data-message-id]').filter({ hasText: afterOffline }))
    ).toBeVisible()

    await a.options.evaluate(async () => {
      const ext = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
      const { GHOST_CHAT_USER_INFO: profile } = await ext.storage.sync.get('GHOST_CHAT_USER_INFO')
      await ext.storage.sync.set({ GHOST_CHAT_USER_INFO: { ...profile, shareDomainActivity: true } })
    })
    await a.page.reload()
    await openWidget(a.page, 'room-a')
    await expectGlobalScope(a.page, false)
    await expect(b.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
    await sendText(a.page, 'opt-in discovery message')
    await expect.poll(() => messagesInStorage(b.options, 'room-b', globalKey)).toContain('opt-in discovery message')
    const relay = (await historyRecords(b.options, 'room-b', globalKey)).find(
      ({ body }) => body === 'opt-in discovery message'
    )
    expect(relay?.fromInfo).toMatchObject({
      origin: 'https://room-a.ghostchat-test.example',
      href: 'https://room-a.ghostchat-test.example',
      title: 'room-a.ghostchat-test.example',
      description: ''
    })
    expect(JSON.stringify(relay)).not.toMatch(/fixture-secret|private-fragment|Private document label|Private metadata/)
  } finally {
    await Promise.all([a.close(), b.close()])
    await signaling.close()
  }
})

test('migrates page history once, leaves the original intact and synchronizes two tabs', async () => {
  test.skip(baseline, '0.6.4 comparison measures startup')
  const signaling = await startSignaling(port)
  const profile = await openProfile('migration-user')
  const key = 'GHOST_CHAT_MESSAGE_LIST'
  const legacyKey = `GHOST_CHAT_0.6.4::${key}`
  try {
    await profile.context.route('https://migrate.ghostchat-test.example/**', async (route) => {
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>Migration fixture</title><script>
          const request = indexedDB.open('keyval-store', 1);
          request.onupgradeneeded = () => request.result.createObjectStore('keyval');
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction('keyval', 'readwrite');
            const store = tx.objectStore('keyval');
            const check = store.get(${JSON.stringify(legacyKey)});
            check.onsuccess = () => {
              if (check.result) return;
              const now = Date.now();
              store.put(JSON.stringify([{id:'legacy-fixture', type:'normal', userId:'legacy', username:'Legacy User',
                userAvatar:'', body:'preserved from 0.6.4', sendTime:now, receiveTime:now, atUsers:[],likeUsers:[],hateUsers:[],
                fromInfo:{ href:location.href, origin:location.origin, hostname:location.hostname, title:document.title }}]),
                ${JSON.stringify(legacyKey)});
            };
          };
          </script><body>Legacy storage test page</body>`
      })
    })
    await signaling.close()
    await openWidget(profile.page, 'migrate')
    await expect(profile.page.getByText('preserved from 0.6.4', { exact: true })).toBeVisible()
    const secondTab = await profile.context.newPage()
    await openWidget(secondTab, 'migrate')
    await expect(secondTab.getByText('preserved from 0.6.4', { exact: true })).toBeVisible()
    await sendText(profile.page, 'same-profile-tab-message')
    await expect(secondTab.getByText('same-profile-tab-message', { exact: true })).toBeVisible()
    expect(
      (await messagesInStorage(profile.options, 'migrate', key)).filter((body) => body === 'preserved from 0.6.4')
    ).toHaveLength(1)
    const original = await profile.page.evaluate(
      async (legacyKey) =>
        await new Promise<boolean>((resolve) => {
          const open = indexedDB.open('keyval-store', 1)
          open.onsuccess = () => {
            const db = open.result
            const get = db.transaction('keyval').objectStore('keyval').get(legacyKey)
            get.onsuccess = () => {
              resolve(typeof get.result === 'string')
              db.close()
            }
          }
        }),
      legacyKey
    )
    expect(original).toBe(true)
  } finally {
    await profile.close()
    await signaling.close()
  }
})

test('release build exchanges a message over public Artico signaling', async () => {
  test.skip(process.env.GHOSTCHAT_MEASURE !== 'live', 'Set GHOSTCHAT_MEASURE=live to use the public service')
  const pairs = Number(process.env.GHOSTCHAT_LIVE_MESSAGE_PAIRS ?? 1)
  const peerPackage = process.env.GHOSTCHAT_DOMAIN_PEER_DIR
  test.setTimeout(45_000 + pairs * 2_000)
  const verifyWorker = process.env.GHOSTCHAT_RUNTIME_ATTEST === '1'
  const a = await openProfile('ghostchat-rc-a', { verifyWorker })
  const b = await openProfile('ghostchat-rc-b', { verifyWorker, package: peerPackage })
  const room = 'live-' + crypto.randomUUID().slice(0, 12)
  const ready = (page: Page) => expect(page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
  const elapsed: number[] = []
  const exchange = async (sender: Page, receiver: Page, body: string) => {
    const started = performance.now()
    await sendText(sender, body)
    const row = (page: Page) => page.locator('[data-message-id]').filter({ hasText: body })
    await expect(row(receiver)).toHaveCount(1)
    await expect(peerAcknowledgement(row(sender))).toBeVisible()
    elapsed.push(performance.now() - started)
  }
  try {
    const started = performance.now()
    await Promise.all([openWidget(a.page, room), openWidget(b.page, room)])
    await Promise.all([ready(a.page), ready(b.page)])
    const discoveryMs = Math.round(performance.now() - started)
    for (let index = 0; index < pairs; index++) {
      await exchange(a.page, b.page, `GhostChat live A ${index} ${room}`)
      await exchange(b.page, a.page, `GhostChat live B ${index} ${room}`)
    }
    elapsed.sort((first, second) => first - second)
    const percentile = (fraction: number) => Math.round(elapsed[Math.ceil(elapsed.length * fraction) - 1]!)
    const p50Ms = percentile(0.5)
    const p95Ms = percentile(0.95)
    const reloadStarted = performance.now()
    await b.page.reload()
    await Promise.all([ready(a.page), ready(b.page)])
    await exchange(b.page, a.page, `GhostChat live reconnect ${room}`)
    console.log(
      'LIVE_ARTICO',
      JSON.stringify({
        discoveryMs,
        acknowledged: pairs * 2,
        p50Ms,
        p95Ms,
        reloadAndDeliveryMs: Math.round(performance.now() - reloadStarted)
      })
    )
  } finally {
    await Promise.all([a.close(), b.close()])
  }
})

test('domain and subdomain exchange live messages without replaying earlier origin history', async () => {
  test.setTimeout(75_000)
  const live = process.env.GHOSTCHAT_MEASURE === 'live'
  const legacy = process.env.GHOSTCHAT_DOMAIN_LEGACY === '1'
  const signaling = live ? undefined : await startSignaling(port)
  const a = await openProfile('domain-a')
  const b = await openProfile('domain-b', { package: process.env.GHOSTCHAT_DOMAIN_PEER_DIR })
  const domain = `ghostchat-check-${crypto.randomUUID().slice(0, 10)}.net`
  const root = domain
  const subdomain = `app.${domain}`
  const oldText = 'Local private history before another origin joined'
  const row = (page: Page, body: string) => page.locator('[data-message-id]').getByText(body, { exact: true })
  try {
    for (const profile of [a, b]) {
      for (const hostname of [root, subdomain]) {
        await profile.context.route(`https://${hostname}/**`, (route) =>
          route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Domain room test</title>' })
        )
      }
    }
    await openWidgetAt(a.page, root)
    await expect(a.page.getByText('Waiting for peers', { exact: true })).toBeVisible()
    await sendText(a.page, oldText)
    await expect(row(a.page, oldText)).toHaveCount(1)
    await openWidgetAt(b.page, subdomain)
    if (legacy) {
      await expect(b.page.getByText('Waiting for peers', { exact: true })).toBeVisible()
      const unsent = '0.8.0 routes this subdomain to a different room'
      await sendText(b.page, unsent)
      await expect(
        b.page.locator('[data-message-id]').filter({ hasText: unsent }).getByText('Local only')
      ).toBeVisible()
      await expect(row(a.page, unsent)).toHaveCount(0)
      return
    }
    const ready = (page: Page) => expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
    await Promise.all([ready(a.page), ready(b.page)])
    for (const [sender, receiver, body] of [
      [a, b, 'Apex to subdomain'],
      [b, a, 'Subdomain to apex']
    ] as const) {
      await sendText(sender.page, body)
      await expect(row(receiver.page, body)).toHaveCount(1)
      await expect(
        peerAcknowledgement(sender.page.locator('[data-message-id]').filter({ hasText: body }))
      ).toBeVisible()
    }
    await openWidgetAt(b.page, subdomain)
    await expect(row(b.page, 'Apex to subdomain')).toHaveCount(1)
    await expect(row(b.page, oldText)).toHaveCount(0)
    await expect(row(a.page, oldText)).toHaveCount(1)
    for (const page of [a.page, b.page]) await scopeControl(page).click()
    await Promise.all([ready(a.page), ready(b.page)])
    for (const [sender, receiver] of [
      [a, b],
      [b, a]
    ] as const) {
      const body = `GhostChat browser check ${crypto.randomUUID().slice(0, 10)}`
      await sendText(sender.page, body)
      await expect(row(receiver.page, body)).toHaveCount(1)
      await expect(
        peerAcknowledgement(sender.page.locator('[data-message-id]').filter({ hasText: body }))
      ).toBeVisible()
    }
  } finally {
    if (process.env.GHOSTCHAT_NATIVE_BROWSER === 'edge') {
      await b.page.close()
      await b.close()
      await a.close()
    } else {
      await Promise.all([a.close(), b.close()])
    }
    await signaling?.close()
  }
})

test('bounded relay-only or automatic WebRTC fallback with isolated TURN', async () => {
  test.skip(!process.env.GHOSTCHAT_TURN_FILE, 'A local TURN credential file is required')
  const impairment = process.env.GHOSTCHAT_TURN_IMPAIRMENT === '1'
  if (impairment) test.setTimeout(70_000)
  const signaling = await startSignaling(port)
  const a = await openProfile('relay-a')
  const b = await openProfile('relay-b')
  try {
    const observers = impairment ? await Promise.all([a, b].map(({ context }) => openIceObserver(context))) : []
    await Promise.all([openWidget(a.page, 'relay'), openWidget(b.page, 'relay')])
    const exchange = async (stage: string, started = performance.now()) => {
      const payload = 'controlled TURN message ' + stage
      const received = b.page.locator('[data-message-id]').getByText(payload, { exact: true })
      const sent = a.page.locator('[data-message-id]').filter({ has: a.page.getByText(payload, { exact: true }) })
      await expect.poll(() => signaling.io.of('/').sockets.size).toBe(2)
      const signalingMs = Math.round(performance.now() - started)
      try {
        await Promise.all(
          [a.page, b.page].map((page) =>
            expect(page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
          )
        )
        const readyMs = Math.round(performance.now() - started)
        const sendStarted = performance.now()
        await sendText(a.page, payload)
        await expect(received).toHaveCount(1)
        await expect(peerAcknowledgement(sent)).toBeVisible()
        if (impairment) {
          console.log(
            JSON.stringify({
              stage,
              signalingMs,
              readyMs,
              ackMs: Math.round(performance.now() - sendStarted),
              delivered: 1,
              signaling: signaling.snapshot(),
              connections: await Promise.all(observers.map(browserIceStates))
            })
          )
        }
      } catch (error) {
        if (impairment) {
          const elapsedMs = Math.round(performance.now() - started)
          const status = async () => {
            if (await peerAcknowledgement(sent).isVisible()) return 'Received by a peer'
            for (const label of ['Delivery unconfirmed', 'Local only']) {
              if (await sent.getByText(label, { exact: true }).isVisible()) return label
            }
            if (
              await sent
                .getByRole('img', { name: 'Sending…', exact: true })
                .or(sent.getByText('Sending…', { exact: true }))
                .isVisible()
            )
              return 'Sending…'
            return 'No send status'
          }
          const atDeadline = await status()
          if (atDeadline === 'Sending…') {
            await expect
              .poll(status, { timeout: 3000 })
              .not.toBe('Sending…')
              .catch(() => {})
          }
          console.log(
            JSON.stringify({
              stage,
              signalingMs,
              elapsedMs,
              received: await received.count(),
              atDeadline,
              finalStatus: await status(),
              ready: await Promise.all(
                [a.page, b.page].map((page) => page.getByText(/^(?:Connected|P2P Ready)$/).isVisible())
              ),
              signaling: signaling.snapshot(),
              connections: await Promise.all(observers.map(browserIceStates))
            })
          )
        }
        throw error
      }
    }
    if (impairment) {
      let firstError: unknown
      try {
        await exchange('initial')
      } catch (error) {
        firstError = error
      }
      const previousSockets = new Set(signaling.io.of('/').sockets.keys())
      const disconnectedAt = performance.now()
      for (const socket of signaling.io.of('/').sockets.values()) socket.conn.close()
      await expect
        .poll(() => [...signaling.io.of('/').sockets.keys()].filter((id) => !previousSockets.has(id)).length, {
          timeout: 15_000
        })
        .toBe(2)
      await exchange('after signaling reconnect', disconnectedAt)
      if (firstError) throw firstError
    } else {
      await exchange('initial')
    }
    expect([...signaling.candidateTypes]).toEqual(['relay'])
    if (process.env.GHOSTCHAT_TURN_FALLBACK_TEST === '1') {
      expect(signaling.directCandidatesDropped).toBeGreaterThan(0)
      console.log(
        `Automatic ICE fallback delivered after suppressing ${signaling.directCandidatesDropped} direct candidates`
      )
    }
  } finally {
    await Promise.all([a.close(), b.close()])
    await signaling.close()
  }
})

test('long-running two-profile lifecycle and message soak', async () => {
  const minutes = Number(process.env.GHOSTCHAT_SOAK_MINUTES ?? 0)
  test.skip(!(minutes > 0), 'Set GHOSTCHAT_SOAK_MINUTES to explicitly run the soak')
  test.setTimeout((minutes + 3) * 60_000)
  const signaling = await startSignaling(port)
  const verifyWorker = process.env.GHOSTCHAT_FIXTURE_EXACT === '1'
  const a = await openProfile('soak-a', { verifyWorker })
  const b = await openProfile('soak-b', { verifyWorker })
  const evidence = process.env.GHOSTCHAT_SOAK_LOG ?? '.output/certification/soak.jsonl'
  const problems: string[] = []
  let consoleErrors = 0
  for (const { page } of [a, b]) {
    page.on('pageerror', (error) => problems.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors++
    })
  }
  try {
    const site = `soak-${crypto.randomUUID().slice(0, 8)}`
    const observers =
      process.env.GHOSTCHAT_SOAK_ICE === '1'
        ? await Promise.all([a, b].map(({ context }) => openIceObserver(context)))
        : []
    const stopTimerTrace = process.env.GHOSTCHAT_SOAK_TRACE_TIMERS === '1' ? await traceTimers(a.context) : undefined
    await Promise.all([openWidget(a.page, site), openWidget(b.page, site)])
    await expect.poll(() => signaling.io.of('/').sockets.size).toBe(2)
    const session = await a.context.newCDPSession(a.page)
    await session.send('Performance.enable')
    const start = Date.now()
    let iteration = 0
    let useGlobal = false
    const sentMessages = { local: new Set<string>(), global: new Set<string>() }
    while (Date.now() - start < minutes * 60_000) {
      if (iteration && iteration % 3 === 0) {
        for (const { page } of [a, b]) await scopeControl(page).click()
        useGlobal = !useGlobal
      }
      if (iteration && iteration % 5 === 0) {
        for (const socket of signaling.io.of('/').sockets.values()) socket.conn.close()
        await expect.poll(() => signaling.io.of('/').sockets.size, { timeout: 15_000 }).toBe(2)
        const spare = await a.context.newPage()
        await spare.goto('https://soak-spare.ghostchat-test.example/')
        await expect(spare.getByRole('button', { name: 'Open GhostChat', exact: true })).toBeVisible()
        await spare.close()
      }
      await Promise.all(
        [a.page, b.page].map((page) =>
          expect(page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
        )
      )
      const body = `soak-${iteration}-${useGlobal ? 'global' : 'local'}`
      const scope = useGlobal ? 'global' : 'local'
      const messageStarted = performance.now()
      await sendText(a.page, body)
      await expect(b.page.locator('[data-message-id]').getByText(body, { exact: true })).toHaveCount(1)
      const sent = a.page.locator('[data-message-id]').filter({ has: a.page.getByText(body, { exact: true }) })
      await expect(peerAcknowledgement(sent)).toBeVisible()
      const ackMs = Math.round(performance.now() - messageStarted)
      sentMessages[scope].add(body)
      const pending = a.page.getByText('Sending…', { exact: true })
      await expect(pending).toHaveCount(0)
      const { metrics } = await session.send('Performance.getMetrics')
      const process = await processSample([a, b])
      const connections = await Promise.all(observers.map(browserIceStates))
      await appendFile(
        evidence,
        JSON.stringify({
          elapsedMs: Date.now() - start,
          iteration,
          scope,
          ackMs,
          sockets: signaling.io.of('/').sockets.size,
          heap: metrics.find(({ name }) => name === 'JSHeapUsedSize')?.value,
          taskSeconds: metrics.find(({ name }) => name === 'TaskDuration')?.value,
          listeners: metrics.find(({ name }) => name === 'JSEventListeners')?.value,
          connections: observers.length ? connections : undefined,
          pending: await pending.count(),
          process,
          pageErrors: problems.length,
          consoleErrors
        }) + '\n'
      )
      iteration++
      const remaining = minutes * 60_000 - (Date.now() - start)
      if (remaining > 0) await new Promise((sleep) => setTimeout(sleep, Math.min(remaining, 30_000)))
    }
    const completedMs = Date.now() - start
    const persisted = { local: 0, global: 0 }
    for (const [scope, key] of [
      ['local', 'GHOST_CHAT_MESSAGE_LIST'],
      ['global', 'GHOST_CHAT_GLOBAL_MESSAGE_LIST']
    ] as const) {
      await expect
        .poll(async () => {
          const rows = await messagesInStorage(b.options, site, key)
          const matching = rows.filter((message) => sentMessages[scope].has(message))
          persisted[scope] = matching.length
          return new Set(matching).size
        })
        .toBe(sentMessages[scope].size)
      expect(persisted[scope]).toBe(sentMessages[scope].size)
    }
    await appendFile(
      evidence,
      JSON.stringify({ completedMs, iteration, persisted, pageErrors: problems.length, consoleErrors }) + '\n'
    )
    expect(problems).toEqual([])
    await Promise.all([a.page.goto('about:blank'), b.page.goto('about:blank')])
    await expect.poll(() => signaling.io.of('/').sockets.size).toBe(0)
    if (stopTimerTrace) {
      const timers = await stopTimerTrace()
      console.log('Browser timer events during the soak and teardown', timers)
      await appendFile(evidence, JSON.stringify({ timers }) + '\n')
    }
  } finally {
    await Promise.all([a.close(), b.close()])
    await signaling.close()
  }
})

async function legacyHistory(page: Page) {
  return page.evaluate(
    async () =>
      new Promise<{ keys: string[]; values: unknown[] }>((resolve, reject) => {
        const open = indexedDB.open('keyval-store', 1)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          if (!db.objectStoreNames.contains('keyval')) {
            db.close()
            resolve({ keys: [], values: [] })
            return
          }
          const txn = db.transaction('keyval')
          const store = txn.objectStore('keyval')
          const keys = store.getAllKeys()
          const values = store.getAll()
          txn.oncomplete = () => {
            db.close()
            resolve({ keys: keys.result.map(String), values: values.result })
          }
          txn.onerror = () => reject(txn.error)
        }
      })
  )
}

test('exact published Chrome ZIP upgrades in place across two origins', async () => {
  const oldZip = process.env.GHOSTCHAT_LEGACY_ZIP
  const newZip = process.env.GHOSTCHAT_CANDIDATE_ZIP
  test.skip(!oldZip || !newZip, 'Both exact ZIP paths are required')
  test.setTimeout(150_000)
  const digest = async (file: string) =>
    createHash('sha256')
      .update(await readFile(file))
      .digest('hex')
  const candidateVersion = JSON.parse(await readFile('package.json', 'utf8')).version as string
  const legacyHash = await digest(oldZip!)
  expect(legacyHash).toBe('490889f74694efa664776635922276ba702065e73aaa24d9e529a82a6546d12d')
  console.log('Exact package SHA-256', { legacy: legacyHash, candidate: await digest(newZip!) })
  const root = await mkdtemp(join(tmpdir(), 'ghostchat-upgrade-'))
  const aPackage = join(root, 'a-package')
  const bPackage = join(root, 'b-package')
  const aData = join(root, 'a-data')
  const bData = join(root, 'b-data')
  const username = 'upgrade-owner'
  const friend = 'upgrade-friend'
  const nextMessage = 'both profiles upgraded'
  const token = crypto.randomUUID().slice(0, 8)
  const sites = [`upgrade-${token}`, `other-${token}`]
  const key = 'GHOST_CHAT_MESSAGE_LIST'
  const widgetKey = 'GHOST_CHAT_APP_STATUS'
  const install = async (zip: string, directory: string) => {
    await rm(directory, { force: true, recursive: true })
    await mkdir(directory)
    execFileSync('unzip', ['-q', resolve(zip), '-d', directory])
  }
  const openApp = (name: string, directory: string, packagePath: string, seed = false) =>
    openProfile(name, { directory, package: packagePath, seed, verifyWorker: true })
  const profileState = (options: Page) =>
    options.evaluate(async () => {
      const ext = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
      return (await ext.storage.sync.get('GHOST_CHAT_USER_INFO')).GHOST_CHAT_USER_INFO
    })

  let a: Awaited<ReturnType<typeof openProfile>> | undefined
  let b: Awaited<ReturnType<typeof openProfile>> | undefined
  const signaling = fixtureUsesPackagedSignaling() ? await startSignaling(port) : undefined
  try {
    await Promise.all([install(oldZip!, aPackage), install(oldZip!, bPackage)])
    a = await openApp(username, aData, aPackage, true)
    b = await openApp(friend, bData, bPackage, true)
    const stableId = a.extensionId
    await a.options.evaluate(async () => {
      const ext = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
      const { GHOST_CHAT_USER_INFO: profile } = await ext.storage.sync.get('GHOST_CHAT_USER_INFO')
      await ext.storage.sync.set({
        GHOST_CHAT_USER_INFO: {
          ...profile,
          avatar:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfp8AAAAASUVORK5CYII=',
          themeMode: 'dark',
          notificationType: 'all'
        }
      })
    })
    const profile = await profileState(a.options)
    const widgetStates = []
    for (const [index, site] of sites.entries()) {
      await Promise.all([openWidget(a.page, site), openWidget(b.page, site)])
      await expect(a.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
      await sendText(b.page, `legacy exchange ${index}`)
      await expect(a.page.getByText(`legacy exchange ${index}`, { exact: true })).toHaveCount(1)
      await expect
        .poll(async () => JSON.stringify((await legacyHistory(a!.page)).values))
        .toContain(`legacy exchange ${index}`)
      const launcher = a.page.locator('ghost-chat button[data-ghostchat-launcher], ghost-chat button:has(video)')
      const readWidget = () =>
        a!.page.evaluate((key) => {
          const legacyKey = Object.keys(localStorage).find(
            (name) => name === `GHOST_CHAT_0.6.4:${key}` || name === `GHOST_CHAT_0.6.4::${key}`
          )
          return JSON.parse((legacyKey && localStorage.getItem(legacyKey)) || 'null')
        }, widgetKey)
      const initialPosition = (await readWidget())?.position
      const bounds = (await launcher.boundingBox())!
      const x = bounds.x + bounds.width / 2
      const y = bounds.y + bounds.height / 2
      await a.page.mouse.move(x, y)
      await a.page.mouse.down()
      await a.page.mouse.move(x - 90 - index * 30, y - 58, { steps: 5 })
      await a.page.mouse.up()
      await expect
        .poll(async () => (await readWidget())?.position?.x ?? Infinity)
        .toBeLessThan(initialPosition?.x ?? 1020)
      widgetStates.push(await readWidget())
    }
    await a.close()
    a = undefined
    await install(newZip!, aPackage)
    a = await openApp(username, aData, aPackage)
    expect(a.extensionId).toBe(stableId)
    expect(await profileState(a.options)).toEqual(profile)

    for (const [index, site] of sites.entries()) {
      const legacyText = `legacy exchange ${index}`
      const extensionWidgetKey = `GHOST_CHAT:https://${site}.ghostchat-test.example:${widgetKey}`
      if (index === 1) {
        expect(await historyRecord(a.options, site, key)).toBeNull()
        await a.worker.evaluate((historyKey) => {
          const worker = globalThis as typeof globalThis & { abortedGhostChatTestMigration?: boolean }
          const put = IDBObjectStore.prototype.put
          IDBObjectStore.prototype.put = function (value, key) {
            const request = put.call(this, value, key)
            if (key === historyKey && value?.migrated) {
              IDBObjectStore.prototype.put = put
              worker.abortedGhostChatTestMigration = true
              this.transaction.abort()
            }
            return request
          }
        }, `https://${site}.ghostchat-test.example:${key}`)
      }
      // Verify the imported open state before interacting with the launcher.
      await a.page.goto(`https://${site}.ghostchat-test.example/`)
      await expect(a.page.locator('ghost-chat textarea')).toBeVisible()
      await expect(a.page.getByText(legacyText, { exact: true })).toHaveCount(1)
      expect(JSON.stringify((await legacyHistory(a.page)).values)).toContain(legacyText)
      await expect.poll(async () => await historyRecord(a!.options, site, key)).toMatchObject({ migrated: true })
      await expect
        .poll(() =>
          a!.options.evaluate(async (key) => {
            const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
            return (await chrome.storage.local.get(key))[key]
          }, extensionWidgetKey)
        )
        .toMatchObject({ open: true, position: widgetStates[index].position })
      if (index === 1) {
        expect(
          await a.worker.evaluate(
            () =>
              (globalThis as typeof globalThis & { abortedGhostChatTestMigration?: boolean })
                .abortedGhostChatTestMigration
          )
        ).toBe(true)
        const cdp = await a.context.newCDPSession(a.page)
        await cdp.send('ServiceWorker.enable')
        await cdp.send('ServiceWorker.stopAllWorkers')
        await cdp.detach()
        await a.page.reload()
        await expect(a.page.getByText(legacyText, { exact: true })).toHaveCount(1)
        console.log('Aborted migration transaction retried successfully and survived a worker restart')
      }
    }

    await b.close()
    b = undefined
    await install(newZip!, bPackage)
    b = await openApp(friend, bData, bPackage)
    await openWidget(b.page, sites[1])
    await expect(a.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
    await sendText(a.page, nextMessage)
    const received = b.page.locator('[data-message-id]').filter({ hasText: nextMessage })
    await expect(received).toHaveCount(1)
    await expect(peerAcknowledgement(a.page).last()).toBeVisible()
    await received.getByRole('button', { name: /^Actions for message/ }).click()
    await b.page.getByRole('menuitemcheckbox', { name: 'Like', exact: true }).click()
    const expectNewHistory = async (options: Page) => {
      await expect
        .poll(async () => (await historyRecords(options, sites[1], key)).filter(({ body }) => body === nextMessage))
        .toMatchObject([{ likeUsers: [{ userId: friend }] }])
    }
    await expectNewHistory(a.options)
    await expectNewHistory(b.options)

    for (const [version, zip] of [
      [candidateVersion, newZip!],
      ['0.6.4', oldZip!],
      [candidateVersion, newZip!]
    ]) {
      await a.close()
      a = undefined
      await install(zip, aPackage)
      a = await openApp(username, aData, aPackage)
      expect(a.extensionId).toBe(stableId)
      expect(await profileState(a.options)).toEqual(profile)
      for (const [index, site] of sites.entries()) {
        const legacyText = `legacy exchange ${index}`
        await openWidget(a.page, site)
        await expect(a.page.getByText(legacyText, { exact: true })).toHaveCount(1)
        expect(JSON.stringify((await legacyHistory(a.page)).values)).toContain(legacyText)
        if (version === candidateVersion) {
          const legacyEntries = (await historyRecords(a.options, site, key)).filter(({ body }) => body === legacyText)
          expect(legacyEntries).toHaveLength(1)
        }
      }
      await expectNewHistory(a.options)
      await expect(a.page.getByText(nextMessage, { exact: true })).toHaveCount(version === candidateVersion ? 1 : 0)
      console.log('Verified retained data after launch', { version })
    }
  } finally {
    await Promise.all([a?.close(), b?.close()])
    await signaling?.close()
    if (process.env.GHOSTCHAT_KEEP_UPGRADE_PROFILES === '1')
      console.log('Disposable upgrade profiles retained at', root)
    else await rm(root, { recursive: true, force: true })
  }
})

test('exact v2 ZIPs interoperate and upgrade in the same profile', async () => {
  const oldZip = process.env.GHOSTCHAT_V2_BASELINE_ZIP
  const newZip = process.env.GHOSTCHAT_CANDIDATE_ZIP
  test.skip(!oldZip || !newZip, 'Requires exact compatible v2 ZIPs')
  test.setTimeout(125_000)
  const signaling = process.env.GHOSTCHAT_MEASURE === 'live' ? undefined : await startSignaling(port)
  const root = await mkdtemp(join(tmpdir(), 'ghostchat-v2-upgrade-'))
  const aPackage = join(root, 'original-path')
  const bPackage = join(root, 'new-peer')
  const aData = join(root, 'original-profile')
  const bData = join(root, 'new-profile')
  const site = 'coexist-' + crypto.randomUUID().slice(0, 10)
  const install = async (archive: string, folder: string) => {
    await mkdir(folder, { recursive: true })
    execFileSync('unzip', ['-q', resolve(archive), '-d', folder])
  }
  const profileState = (options: Page) =>
    options.evaluate(async () => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
      return (await chrome.storage.sync.get('GHOST_CHAT_USER_INFO')).GHOST_CHAT_USER_INFO
    })
  const widgetStatus = (options: Page) =>
    options.evaluate(async (key) => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
      return (await chrome.storage.local.get(key))[key]
    }, `GHOST_CHAT:https://${site}.ghostchat-test.example:GHOST_CHAT_APP_STATUS`)
  const scope = (page: Page) => scopeControl(page)
  const ready = (page: Page) => expect(page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 30_000 })
  const copy = (page: Page, body: string) =>
    expect(page.locator('[data-message-id]').getByText(body, { exact: true })).toHaveCount(1)
  const exchange = async (from: Page, to: Page, body: string) => {
    await sendText(from, body)
    await copy(to, body)
    await expect(peerAcknowledgement(from.locator('[data-message-id]').filter({ hasText: body }))).toBeVisible()
  }
  let a: Awaited<ReturnType<typeof openProfile>> | undefined
  let b: Awaited<ReturnType<typeof openProfile>> | undefined
  try {
    await Promise.all([install(oldZip!, aPackage), install(newZip!, bPackage)])
    a = await openProfile('original-reader', { directory: aData, package: aPackage, verifyWorker: true })
    b = await openProfile('new-reader', { directory: bData, package: bPackage, verifyWorker: true })
    await a.options.evaluate(async () => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
      const user = (await chrome.storage.sync.get('GHOST_CHAT_USER_INFO')).GHOST_CHAT_USER_INFO
      await chrome.storage.sync.set({
        GHOST_CHAT_USER_INFO: {
          ...user,
          themeMode: 'dark',
          notificationEnabled: true,
          notificationType: 'at',
          shareDomainActivity: false
        }
      })
    })
    const preferences = await profileState(a.options)
    const identity = a.extensionId
    await Promise.all([openWidget(a.page, site), openWidget(b.page, site)])
    await Promise.all([ready(a.page), ready(b.page)])
    const previousPosition = (await widgetStatus(a.options)).position
    const launcher = (await a.page.getByRole('button', { name: 'Close GhostChat' }).boundingBox())!
    await a.page.mouse.move(launcher.x + launcher.width / 2, launcher.y + launcher.height / 2)
    await a.page.mouse.down()
    await a.page.mouse.move(launcher.x + launcher.width / 2 - 82, launcher.y + launcher.height / 2 - 38, { steps: 5 })
    await a.page.mouse.up()
    await expect.poll(async () => (await widgetStatus(a!.options)).position.x).toBeLessThan(previousPosition.x - 35)
    const originalWidget = await widgetStatus(a.options)
    const local = `Mixed Local ${site}`
    const response = `Mixed reply ${site}`
    const global = `Mixed Global ${site}`
    const globalReply = `Mixed Global response ${site}`
    await exchange(a.page, b.page, local)
    await exchange(b.page, a.page, response)
    await Promise.all([scope(a.page).press('Space'), scope(b.page).press('Space')])
    await Promise.all([ready(a.page), ready(b.page)])
    await exchange(b.page, a.page, global)
    await exchange(a.page, b.page, globalReply)
    await a.close()
    a = undefined
    await rm(aPackage, { recursive: true })
    await install(newZip!, aPackage)
    a = await openProfile('original-reader', { directory: aData, package: aPackage, seed: false, verifyWorker: true })
    expect(a.extensionId).toBe(identity)
    expect(await profileState(a.options)).toEqual(preferences)
    await openWidget(a.page, site)
    await expect(a.page.locator('ghost-chat #app')).toHaveClass(/dark/)
    await expect.poll(() => widgetStatus(a!.options)).toMatchObject({ open: true, position: originalWidget.position })
    await copy(a.page, local)
    await copy(a.page, response)
    await scope(a.page).press('Space')
    await copy(a.page, global)
    await copy(a.page, globalReply)
    await ready(a.page)
    const next = `After same-ID upgrade ${site}`
    await exchange(a.page, b.page, next)
    await a.page.reload()
    if (!(await scope(a.page).isGlobal())) await scope(a.page).press('Space')
    await copy(a.page, global)
    await copy(a.page, next)
  } finally {
    await Promise.all([a?.close(), b?.close()])
    await signaling?.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('exact 0.8.0 and 0.8.1 share Global and upgrade origin-local history without bridging legacy Local', async () => {
  const oldZip = process.env.GHOSTCHAT_080_ZIP
  const newZip = process.env.GHOSTCHAT_081_ZIP
  test.skip(!oldZip || !newZip, 'Exact 0.8.0 and 0.8.1 archives required')
  test.setTimeout(85_000)
  const signaling = process.env.GHOSTCHAT_MEASURE === 'live' ? undefined : await startSignaling(port)
  const root = await mkdtemp(join(tmpdir(), 'ghostchat-081-upgrade-'))
  const oldPackage = join(root, 'upgrade-path')
  const newPackage = join(root, 'new-peer')
  const directory = join(root, 'same-profile')
  const hostname = `app.ghostchat-compat-${crypto.randomUUID().slice(0, 10)}.net`
  const legacy = 'History created before the domain-room upgrade'
  const privateRow = (page: Page) => page.locator('[data-message-id]').getByText(legacy, { exact: true })
  const install = async (archive: string, folder: string) => {
    await mkdir(folder, { recursive: true })
    execFileSync('unzip', ['-q', resolve(archive), '-d', folder])
  }
  const open = async (profile: Awaited<ReturnType<typeof openProfile>>) => {
    await profile.context.route(`https://${hostname}/**`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Upgrade fixture</title>' })
    )
    await openWidgetAt(profile.page, hostname)
  }
  let a: Awaited<ReturnType<typeof openProfile>> | undefined
  let b: Awaited<ReturnType<typeof openProfile>> | undefined
  try {
    await Promise.all([install(oldZip!, oldPackage), install(newZip!, newPackage)])
    a = await openProfile('legacy-subdomain', { directory, package: oldPackage, verifyWorker: true })
    const extensionId = a.extensionId
    b = await openProfile('unified-subdomain', { package: newPackage, verifyWorker: true })
    await Promise.all([open(a), open(b)])
    await expect(a.page.getByText('Waiting for peers', { exact: true })).toBeVisible()
    await expect(b.page.getByText('Waiting for peers', { exact: true })).toBeVisible()
    await sendText(a.page, legacy)
    await expect(privateRow(a.page)).toHaveCount(1)
    await expect(privateRow(b.page)).toHaveCount(0)
    const scope = (page: Page) => scopeControl(page)
    await Promise.all([scope(a.page).press('Space'), scope(b.page).press('Space')])
    for (const [sender, receiver] of [
      [a, b],
      [b, a]
    ] as const) {
      const body = `GhostChat mixed Global ${crypto.randomUUID().slice(0, 10)}`
      await expect(sender.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
      await sendText(sender.page, body)
      await expect(receiver.page.locator('[data-message-id]').getByText(body, { exact: true })).toHaveCount(1)
      await expect(
        peerAcknowledgement(sender.page.locator('[data-message-id]').filter({ hasText: body }))
      ).toBeVisible()
    }
    await expect
      .poll(() =>
        a!.worker.evaluate(async (text) => {
          const records = await new Promise<unknown[]>((resolve) => {
            const open = indexedDB.open('ghostchat')
            open.onsuccess = () => {
              const rows = open.result.transaction('history-v1').objectStore('history-v1').getAll()
              rows.onsuccess = () => {
                resolve(rows.result)
                open.result.close()
              }
            }
          })
          return JSON.stringify(records).includes(text)
        }, legacy)
      )
      .toBe(true)
    await a.close()
    a = undefined
    await rm(oldPackage, { recursive: true })
    await install(newZip!, oldPackage)
    a = await openProfile('legacy-subdomain', { directory, package: oldPackage, seed: false, verifyWorker: true })
    expect(a.extensionId).toBe(extensionId)
    await open(a)
    if (await scope(a.page).isGlobal()) await scope(a.page).press('Space')
    await scope(b.page).press('Space')
    await expect(privateRow(a.page)).toHaveCount(1)
    await expect(a.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
    await expect(privateRow(b.page)).toHaveCount(0)
    const fresh = 'New message after upgrade'
    await sendText(a.page, fresh)
    await expect(b.page.locator('[data-message-id]').getByText(fresh, { exact: true })).toHaveCount(1)
  } finally {
    await Promise.all([a?.close(), b?.close()])
    await signaling?.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('exact release ZIPs keep legacy and v2 live rooms isolated', async () => {
  const oldZip = process.env.GHOSTCHAT_LEGACY_ZIP
  const newZip = process.env.GHOSTCHAT_CANDIDATE_ZIP
  test.skip(!oldZip || !newZip, 'Both exact ZIP paths are required')
  test.setTimeout(60_000)
  const root = await mkdtemp(join(tmpdir(), 'ghostchat-mixed-'))
  const oldPath = join(root, 'old')
  const newPath = join(root, 'new')
  let oldProfile: Awaited<ReturnType<typeof openProfile>> | undefined
  let newProfile: Awaited<ReturnType<typeof openProfile>> | undefined
  const signaling = fixtureUsesPackagedSignaling() ? await startSignaling(port) : undefined
  try {
    execFileSync('unzip', ['-q', resolve(oldZip!), '-d', oldPath])
    execFileSync('unzip', ['-q', resolve(newZip!), '-d', newPath])
    oldProfile = await openProfile('legacy-version', { package: oldPath })
    newProfile = await openProfile('candidate-version', { package: newPath })
    const site = `mixed-${crypto.randomUUID().slice(0, 8)}`
    await Promise.all([openWidget(oldProfile.page, site), openWidget(newProfile.page, site)])
    await expect(newProfile.page.getByText(/^(?:Waiting for peers|P2P Waiting Peer)$/)).toBeVisible({ timeout: 25_000 })
    await sendText(newProfile.page, 'v2 isolated message')
    await expect(newProfile.page.getByText('Local only').last()).toBeVisible()
    await sendText(oldProfile.page, 'legacy isolated message')
    await expect(oldProfile.page.getByText('legacy isolated message', { exact: true })).toHaveCount(1)
    await expect(oldProfile.page.getByText('v2 isolated message', { exact: true })).toHaveCount(0)
    await expect(newProfile.page.getByText('legacy isolated message', { exact: true })).toHaveCount(0)

    await Promise.all(
      [oldProfile.page, newProfile.page].map(async (page) => {
        await openWidget(page, site + '-global')
        await page.getByRole('button', { name: /Join Global Lobby/i }).click()
        await expectGlobalScope(page, true)
        await expect(page.locator('ghost-chat textarea')).toBeVisible()
        if (page === newProfile?.page) {
          await expect(page.getByRole('textbox', { name: /Message to Global/ })).toBeVisible()
        }
      })
    )
    await expect(newProfile.page.getByText(/^(?:Waiting for peers|P2P Waiting Peer)$/)).toBeVisible()
    await sendText(newProfile.page, 'v2 isolated global message')
    await expect(newProfile.page.getByText('v2 isolated global message', { exact: true })).toHaveCount(1)
    await sendText(oldProfile.page, 'legacy isolated global message')
    await expect(oldProfile.page.getByText('legacy isolated global message', { exact: true })).toHaveCount(1)
    await expect(oldProfile.page.getByText('v2 isolated global message', { exact: true })).toHaveCount(0)
    await expect(newProfile.page.getByText('legacy isolated global message', { exact: true })).toHaveCount(0)
  } finally {
    await Promise.all([oldProfile?.close(), newProfile?.close()])
    await signaling?.close()
    await rm(root, { recursive: true, force: true })
  }
})

async function processSample(profiles: { context: BrowserContext }[]) {
  const samples = await Promise.all(
    profiles.map(async ({ context }) => {
      const session = await context.browser()!.newBrowserCDPSession()
      try {
        return (await session.send('SystemInfo.getProcessInfo')).processInfo
      } finally {
        await session.detach()
      }
    })
  )
  const processes = samples.flat()
  const rss = execFileSync('ps', ['-o', 'rss=', '-p', processes.map(({ id }) => id).join(',')], {
    encoding: 'utf8'
  })
  return {
    sampledAt: Date.now(),
    processes: processes.length,
    rssKiB: rss
      .trim()
      .split(/\s+/)
      .reduce((total, value) => total + Number(value), 0),
    cpuSeconds: processes.reduce((total, entry) => total + entry.cpuTime, 0)
  }
}

async function onlineCount(page: Page) {
  const label = await page.getByRole('button', { name: /^\d+ (?:person|people) here$/ }).innerText()
  return Number(label.trim().split(' ')[0])
}

async function openIceObserver(context: BrowserContext) {
  const page = await context.newPage()
  await page.goto('chrome://webrtc-internals/')
  return page
}

async function traceTimers(context: BrowserContext) {
  type TimerTraceEvent = {
    name: string
    pid: number
    tid: number
    args?: { data?: { timerId?: number; singleShot?: boolean } }
  }
  const session = await context.browser()!.newBrowserCDPSession()
  const active = new Map<string, boolean>()
  const events = { installed: 0, fired: 0, removed: 0 }
  session.on('Tracing.dataCollected', ({ value }) => {
    for (const { name, pid, tid, args } of value as unknown as TimerTraceEvent[]) {
      const data = args?.data
      if (typeof data?.timerId !== 'number') continue
      const key = `${pid}:${tid}:${data.timerId}`
      if (name === 'TimerInstall') {
        active.set(key, data.singleShot === true)
        events.installed++
      } else if (name === 'TimerFire' && active.has(key)) {
        events.fired++
        if (active.get(key)) active.delete(key)
      } else if (name === 'TimerRemove' && active.delete(key)) {
        events.removed++
      }
    }
  })
  const completed = new Promise<void>((resolveTrace) => session.once('Tracing.tracingComplete', () => resolveTrace()))
  await session.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' })
  return async () => {
    await session.send('Tracing.end')
    await completed
    await session.detach()
    return { ...events, unresolved: active.size }
  }
}

async function browserIceStates(page: Page) {
  return await page.evaluate(async (url) => {
    const { peerConnectionDataStore } = await import(url)
    type Update = { type: string; value: string }
    type Connection = { toJSON(): { updateLog: Update[] } }
    const states = ['new', 'checking', 'connecting', 'connected', 'completed', 'disconnected', 'failed', 'closed']
    const records = Object.values(peerConnectionDataStore) as Connection[]
    function summarize(eventType: string) {
      const current: Record<string, number> = {}
      const transitions: Record<string, number> = {}
      for (const record of records) {
        const { updateLog } = record.toJSON()
        const observed = updateLog
          .filter(({ type }) => type === eventType)
          .map(({ value }) => value.replaceAll('"', ''))
          .filter((state) => states.includes(state))
        const last = observed.at(-1) ?? 'unknown'
        current[last] = (current[last] ?? 0) + 1
        for (const state of observed) transitions[state] = (transitions[state] ?? 0) + 1
      }
      return { current, transitions }
    }
    return {
      connections: records.length,
      ice: summarize('oniceconnectionstatechange'),
      transport: summarize('onconnectionstatechange')
    }
  }, 'chrome://webrtc-internals/dump_creator.js')
}

test('real WebRTC reachability with independent participant profiles', async () => {
  const levels = (process.env.GHOSTCHAT_PEER_LEVELS ?? '')
    .split(',')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 2 && n <= 40)
  test.skip(!levels.length, 'Set GHOSTCHAT_PEER_LEVELS for a controlled browser load run')
  test.setTimeout(180_000 * levels.length)
  const signaling = await startSignaling(port)
  const evidence = process.env.GHOSTCHAT_MATRIX_LOG
  const historyKey = 'GHOST_CHAT_MESSAGE_LIST'
  try {
    for (const count of levels) {
      const profiles: Awaited<ReturnType<typeof openProfile>>[] = []
      const iceObservers: Page[] = []
      const site = `participants-${count}`
      const canFillMesh = count <= 33
      try {
        console.log(`Opening ${count} independent browser profiles`)
        for (let index = 0; index < count; index++) {
          const profile = await openProfile(`load-${index}`, { reduceMotion: !canFillMesh })
          profiles.push(profile)
          if (process.env.GHOSTCHAT_MATRIX_ICE === '1') {
            iceObservers.push(await openIceObserver(profile.context))
          }
        }
        const before = await processSample(profiles)
        const started = Date.now()
        await Promise.all(profiles.map(({ page }) => openWidget(page, site)))
        const onlineCounts = () => Promise.all(profiles.map(({ page }) => onlineCount(page)))
        const readiness = canFillMesh
          ? await expect
              .poll(onlineCounts, { timeout: 25_000 })
              .toEqual(Array(count).fill(count))
              .then(
                () => true,
                () => false
              )
          : await expect
              .poll(async () => Math.min(...(await onlineCounts())), { timeout: 25_000 })
              .toBeGreaterThan(1)
              .then(
                () => true,
                () => false
              )
        const readyMs = Date.now() - started
        const beforeDeliveryOnline = await onlineCounts()
        const sentAt: number[] = []
        const bodies = profiles.map((_, index) => `mesh-${count}-sender-${index}`)
        for (const [index, { page }] of profiles.entries()) {
          sentAt[index] = Date.now()
          await sendText(page, bodies[index])
        }
        const readMatrix = async () =>
          await Promise.all(
            profiles.map(async ({ options }) => {
              const entries = await historyRecords(options, site, historyKey)
              return bodies.map((body, index) => {
                const copies = entries.filter((entry) => entry.body === body)
                const receiveTime = copies[0]?.receiveTime
                return { copies: copies.length, ms: receiveTime && receiveTime - sentAt[index] }
              })
            })
          )
        if (canFillMesh) {
          await expect
            .poll(
              async () => {
                const rows = await readMatrix()
                return rows.every((row) => row.every(({ copies }) => copies === 1))
              },
              { timeout: 15_000 }
            )
            .toBe(true)
            .catch(() => {})
        }
        const acked = await Promise.all(
          profiles.map(async ({ page }, index) => {
            const message = page
              .locator('[data-message-id]')
              .filter({ has: page.getByText(bodies[index], { exact: true }) })
            try {
              await expect(peerAcknowledgement(message)).toBeVisible({ timeout: 5_000 })
              return true
            } catch {
              return false
            }
          })
        )
        const matrix = await readMatrix()
        const after = await processSample(profiles)
        const readIce = () => Promise.all(iceObservers.map((page) => browserIceStates(page).catch(() => null)))
        const ice = await readIce()
        const ownMessages = matrix.filter((row, index) => row[index].copies === 1).length
        const missing = matrix.reduce(
          (total, row, receiver) =>
            total + row.filter(({ copies }, sender) => receiver !== sender && copies === 0).length,
          0
        )
        const duplicates = matrix.reduce(
          (total, row) => total + row.reduce((extra, { copies }) => extra + Math.max(0, copies - 1), 0),
          0
        )
        const latency = matrix
          .flatMap((row, receiver) =>
            row.flatMap(({ ms }, sender) => (receiver !== sender && typeof ms === 'number' && ms >= 0 ? [ms] : []))
          )
          .sort((a, b) => a - b)
        const sockets = signaling.io.of('/').sockets.size
        const signalingCounts = signaling.snapshot()
        let reconnected = false
        let recoveryError: string | undefined
        if (canFillMesh && readiness) {
          const socket = [...signaling.io.of('/').sockets.values()][0]
          socket.conn.close()
          try {
            await expect
              .poll(
                async () => {
                  const replacement = [...signaling.io.of('/').sockets.values()].some(
                    (next) => next.id !== socket.id && next.handshake.query.id === socket.handshake.query.id
                  )
                  return replacement && (await onlineCounts()).every((online) => online === count)
                },
                { timeout: 25_000 }
              )
              .toBe(true)
            await sendText(profiles[0].page, 'mesh-recovery')
            await expect
              .poll(
                async () =>
                  await Promise.all(
                    profiles.map(
                      async ({ options }) =>
                        (await messagesInStorage(options, site, historyKey)).filter((item) => item === 'mesh-recovery')
                          .length
                    )
                  ),
                { timeout: 15_000 }
              )
              .toEqual(Array(count).fill(1))
            reconnected = true
          } catch (error) {
            recoveryError = error instanceof Error ? error.message : String(error)
          }
        }
        const report = {
          participants: count,
          readyMs,
          readiness,
          beforeDeliveryOnline,
          ownMessages,
          missing,
          duplicates,
          acked,
          p50Ms: latency[Math.floor(latency.length / 2)],
          p95Ms: latency[Math.floor(latency.length * 0.95)],
          maxMs: latency.at(-1),
          reconnected,
          recoveryError,
          sockets,
          signalingCounts,
          ice,
          iceAfterRecovery: reconnected ? await readIce() : [],
          before,
          after,
          cpuPercentDuringRun:
            (100 * (after.cpuSeconds - before.cpuSeconds)) / ((after.sampledAt - before.sampledAt) / 1000),
          matrix
        }
        if (evidence) await appendFile(evidence, JSON.stringify(report) + '\n')
        console.log(JSON.stringify({ ...report, matrix: undefined }))
        expect.soft(readiness, `Readiness with ${count} profiles`).toBe(true)
        expect.soft(ownMessages, 'Each sender persisted its own message once').toBe(count)
        expect.soft(acked.filter(Boolean), 'Each sender received an application ACK').toHaveLength(count)
        expect.soft(duplicates, 'Duplicate persisted messages').toBe(0)
        expect.soft(Math.max(...beforeDeliveryOnline), '32 remote sessions plus self').toBeLessThanOrEqual(33)
        expect.soft(Math.min(...beforeDeliveryOnline), 'Each profile retained an identified peer').toBeGreaterThan(1)
        if (canFillMesh) {
          expect.soft(missing, `Missing all-to-all deliveries with ${count} profiles`).toBe(0)
          expect.soft(reconnected, 'Full mesh and delivery after isolated socket interruption').toBe(true)
        }
        if (count === 33 && process.env.GHOSTCHAT_MATRIX_LATE_JOIN === '1') {
          const late = await openProfile('load-late', { reduceMotion: true })
          try {
            await openWidget(late.page, site)
            await expect(late.page.getByText(/^(?:Waiting for peers|P2P Waiting Peer)$/)).toBeVisible()
            const online = await onlineCounts()
            expect(online).toEqual(Array(count).fill(count))
            const existingMessage = 'established mesh after late join'
            await sendText(profiles[0].page, existingMessage)
            await expect
              .poll(() =>
                Promise.all(profiles.map(({ options }) => messagesInStorage(options, site, historyKey))).then((lists) =>
                  lists.map((list) => list.filter((body) => body === existingMessage).length)
                )
              )
              .toEqual(Array(count).fill(1))
            const lateMessage = 'over-cap local message'
            await sendText(late.page, lateMessage)
            await expect(
              late.page.locator('[data-message-id]').filter({ hasText: lateMessage }).getByText('Local only')
            ).toBeVisible()
            await expect(late.page.getByText(existingMessage, { exact: true })).toHaveCount(0)
            console.log('Late join at capacity retained all 33 existing recipients and reported local-only delivery')
          } finally {
            await late.close()
          }
        }
      } finally {
        await Promise.all(profiles.map(({ close }) => close()))
      }
    }
  } finally {
    await signaling.close()
  }
})

test('tab scaling resource measurements with the widget closed and open', async () => {
  const levels = [1, 5, 10, 20]
  test.skip(process.env.GHOSTCHAT_TAB_MATRIX !== '1', 'Enable the explicit 20-tab measurement')
  test.setTimeout(150_000)
  const signaling = await startSignaling(port)
  const user = await openProfile('tabs', { bfcache: true })
  const pages: Page[] = []
  try {
    const cdp = await user.context.newCDPSession(user.page)
    const browser = await user.context.browser()!.newBrowserCDPSession()
    await cdp.send('Performance.enable')
    const sample = async () => {
      const resourcesBefore = await processSample([user])
      const before = await cdp.send('Performance.getMetrics')
      await new Promise((sleep) => setTimeout(sleep, 1500))
      const after = await cdp.send('Performance.getMetrics')
      const resourcesAfter = await processSample([user])
      const metric = (data: typeof after, name: string) => data.metrics.find((item) => item.name === name)?.value ?? 0
      return {
        heap: metric(after, 'JSHeapUsedSize'),
        taskMsOver1500: Math.round((metric(after, 'TaskDuration') - metric(before, 'TaskDuration')) * 1000),
        rssKiB: resourcesAfter.rssKiB,
        processes: resourcesAfter.processes,
        cpuPercent:
          (100 * (resourcesAfter.cpuSeconds - resourcesBefore.cpuSeconds)) /
          ((resourcesAfter.sampledAt - resourcesBefore.sampledAt) / 1000)
      }
    }
    for (const count of levels) {
      while (pages.length < count) {
        let page: Page
        if (pages.length === 1) {
          const secondWindow = user.context.waitForEvent('page')
          await browser.send('Target.createTarget', { url: 'about:blank', newWindow: true })
          page = await secondWindow
          const windowSession = await user.context.newCDPSession(page)
          const window = await windowSession.send('Browser.getWindowForTarget')
          expect(window.windowId).not.toBe((await cdp.send('Browser.getWindowForTarget')).windowId)
          await windowSession.detach()
        } else page = pages.length ? await user.context.newPage() : user.page
        await page.goto(`https://tabs-${pages.length % 3}.ghostchat-test.example/`)
        await expect(
          page.locator('ghost-chat button[data-ghostchat-launcher], ghost-chat button:has(video)')
        ).toBeVisible()
        pages.push(page)
      }
      await expect.poll(() => signaling.io.of('/').sockets.size).toBe(count)
      const closed = await sample()
      const originTabs = pages.slice(0, 3)
      for (const page of originTabs)
        await page.locator('ghost-chat button[data-ghostchat-launcher], ghost-chat button:has(video)').click()
      await Promise.all(pages.map((page) => expect(page.locator('ghost-chat textarea')).toBeVisible()))
      await expect(user.page.getByRole('button', { name: '1 person here', exact: true })).toBeVisible()
      if (count === 5) {
        const text = 'shared tab history'
        await sendText(user.page, text)
        for (const page of [pages[0], pages[3]]) {
          await expect(page.locator('[data-message-id]').getByText(text, { exact: true })).toHaveCount(1)
        }
        await expect
          .poll(
            async () =>
              (await messagesInStorage(user.options, 'tabs-0', 'GHOST_CHAT_MESSAGE_LIST')).filter(
                (body) => body === text
              ).length
          )
          .toBe(1)
      }
      const open = await sample()
      console.log(JSON.stringify({ tabs: count, signalingSockets: signaling.io.of('/').sockets.size, closed, open }))
      for (const page of originTabs)
        await page.locator('ghost-chat button[data-ghostchat-launcher], ghost-chat button:has(video)').click()
      await Promise.all(pages.map((page) => expect(page.locator('ghost-chat textarea')).toHaveCount(0)))
    }
    await Promise.all(pages.slice(1).map((page) => page.close()))
    await expect.poll(() => signaling.io.of('/').sockets.size).toBe(1)
  } finally {
    await user.close()
    await signaling.close()
  }
})

test('two receiving tabs register one notification per message', async () => {
  test.skip(process.env.GHOSTCHAT_NOTIFICATIONS !== '1', 'Explicit browser notification test')
  test.setTimeout(60_000)
  const signaling = await startSignaling(port)
  const a = await openProfile('notification-receiver')
  const b = await openProfile('notification-sender')
  try {
    await a.options.evaluate(async () => {
      const ext = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
      const { GHOST_CHAT_USER_INFO: profile } = await ext.storage.sync.get('GHOST_CHAT_USER_INFO')
      await ext.storage.sync.set({
        GHOST_CHAT_USER_INFO: { ...profile, notificationEnabled: true, notificationType: 'all' }
      })
    })
    const secondTab = await a.context.newPage()
    await Promise.all([openWidget(a.page, 'notifications'), openWidget(b.page, 'notifications')])
    await openWidget(secondTab, 'notifications')
    await expect(b.page.getByRole('button', { name: '2 people here', exact: true })).toBeVisible({ timeout: 25_000 })
    await a.options.bringToFront()
    for (const body of ['first notification', 'second notification']) {
      await sendText(b.page, body)
      for (const page of [a.page, secondTab]) await expect(page.getByText(body, { exact: true })).toHaveCount(1)
    }
    const activeIds = () =>
      a.options.evaluate(async () => {
        const ext = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
        return await new Promise<string[]>((resolve) => {
          ext.notifications.getAll((items) => resolve(Object.keys(items)))
        })
      })
    await expect
      .poll(async () => (await activeIds()).filter((id) => id.startsWith('ghostchat-message:')).length)
      .toBe(2)
  } finally {
    await Promise.all([a.close(), b.close()])
    await signaling.close()
  }
})

test('exact widget interactions preserve chat and discovery features', async () => {
  test.skip(process.env.GHOSTCHAT_PARITY !== '1', 'Explicit browser feature acceptance')
  test.setTimeout(120_000)
  const signaling = await startSignaling(port)
  const a = await openProfile('parity-alice')
  const b = await openProfile('parity-bob')
  const png = {
    name: 'ghostchat-test.png',
    mimeType: 'image/png',
    buffer: await readFile(join(extension, 'icons/icon-48.png'))
  }
  const site = 'feature-parity'
  const row = (page: Page, text: string) =>
    page.locator('[data-message-id]').filter({ has: page.getByText(text, { exact: true }) })
  try {
    await test.step('custom avatar, options and theme', async () => {
      await a.options.locator('input[type=file]').setInputFiles(png)
      await a.options.getByRole('radio', { name: 'Dark' }).click()
      await a.options.getByRole('button', { name: 'Save', exact: true }).click()
      await expect
        .poll(() =>
          a.options.evaluate(async () => {
            const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
            const { GHOST_CHAT_USER_INFO: profile } = await chrome.storage.sync.get('GHOST_CHAT_USER_INFO')
            return { avatar: profile?.avatar?.startsWith('data:image/') === true, theme: profile?.themeMode }
          })
        )
        .toEqual({ avatar: true, theme: 'dark' })
      await a.page.setViewportSize({ width: 1500, height: 900 })
      await b.page.addInitScript(() => {
        Object.defineProperty(window, 'ethereum', { value: { isMetaMask: true }, configurable: true })
      })
      await Promise.all([openWidget(a.page, site), openWidget(b.page, site)])
      await expect(a.page.locator('ghost-chat #app')).toHaveClass(/\bdark\b/)
      for (const [choice, expected] of [
        ['Light', 'light'],
        ['System', 'dark']
      ]) {
        await a.page.emulateMedia({ colorScheme: 'dark' })
        await a.options.getByRole('radio', { name: choice }).click()
        await a.options.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(a.page.locator('ghost-chat #app')).toHaveClass(new RegExp('\\b' + expected + '\\b'))
      }
    })
    await test.step('launcher drag and panel resize', async () => {
      const move = async (locator: ReturnType<Page['locator']>, dx: number, dy: number) => {
        const bounds = (await locator.boundingBox())!
        const x = bounds.x + bounds.width / 2
        const y = bounds.y + bounds.height / 2
        await a.page.mouse.move(x, y)
        await a.page.mouse.down()
        await a.page.mouse.move(x + dx, y + dy, { steps: 6 })
        await a.page.mouse.up()
        return bounds
      }
      const launcher = a.page.getByRole('button', { name: 'Close GhostChat' })
      const original = await move(launcher, -90, -52)
      await expect.poll(async () => (await launcher.boundingBox())?.x ?? Infinity).toBeLessThan(original.x - 30)
      const handle = a.page.locator('ghost-chat .cursor-ew-resize')
      const panel = handle.locator('..')
      const width = (await panel.boundingBox())!.width
      await move(handle, -64, 0)
      await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThan(width + 20)
    })
    await test.step('wallet context, simulated presence and leaderboards', async () => {
      await b.page.getByRole('button', { name: /^(?:Site signals|Signals \d+\/100)$/i }).click()
      await expect(b.page.getByText('Wallet provider detected', { exact: true })).toBeVisible()
      await b.page.keyboard.press('Escape')
      await b.page.locator('ghost-chat textarea').click()
      for (const scope of ['Local', 'Global']) {
        if (scope === 'Global') await scopeControl(a.page).click()
        await a.page.getByRole('button', { name: /^\d+ (?:person|people) here$/ }).click()
        await expect(a.page.getByText('Simulated bots', { exact: true })).toBeVisible()
        await expect(a.page.getByText('Simulated AI', { exact: true })).toBeVisible()
        await a.page.keyboard.press('Escape')
        await a.page.locator('ghost-chat textarea').focus()
      }
      await a.page.getByRole('tab', { name: 'Discover' }).click()
      await a.page.getByRole('button', { name: 'Trending', exact: true }).click()
      await expect(a.page.getByText('Global Trending Projects', { exact: true })).toBeVisible()
      await a.page.getByRole('button', { name: 'New & Rising', exact: true }).click()
      await expect(a.page.getByText('New & Rising Projects', { exact: true })).toBeVisible()
      await scopeControl(a.page).click()
      await expect(a.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
    })
    await test.step('typing, formatted text, reply, mention and reaction', async () => {
      const composer = a.page.locator('ghost-chat textarea')
      await composer.fill('**parity formatted**')
      await expect(b.page.getByText('parity-alice is typing...', { exact: true })).toBeVisible()
      await composer.press('Enter')
      await expect(row(b.page, 'parity formatted').locator('strong')).toHaveText('parity formatted')
      const actions = row(b.page, 'parity formatted').getByRole('button', {
        name: 'Actions for message from parity-alice'
      })
      await actions.focus()
      await actions.press('ArrowDown')
      const replyAction = b.page.getByRole('menuitem', { name: 'Reply', exact: true })
      await expect(replyAction).toBeFocused()
      await b.page.keyboard.press('ArrowDown')
      await expect(b.page.getByRole('menuitemcheckbox', { name: 'Like', exact: true })).toBeFocused()
      await b.page.keyboard.press('End')
      await expect(b.page.getByRole('menuitemcheckbox', { name: 'Dislike', exact: true })).toBeFocused()
      await b.page.keyboard.press('Home')
      await expect(replyAction).toBeFocused()
      await b.page.keyboard.press('Tab')
      await expect(replyAction).toHaveCount(0)
      await expect(actions).not.toBeFocused()
      await actions.focus()
      await actions.press('ArrowDown')
      await replyAction.press('Escape')
      await expect(actions).toBeFocused()
      await actions.press('Enter')
      await replyAction.press('Enter')
      await expect(b.page.getByText('Replying to parity-alice', { exact: true })).toBeVisible()
      const reply = b.page.locator('ghost-chat textarea')
      await expect(reply).toBeFocused()
      await reply.pressSequentially('reply fixture @a', { delay: 40 })
      const suggestion = b.page
        .locator('ghost-chat .fixed[class*="-translate-y-full"]')
        .getByText('parity-alice', { exact: true })
      await expect(suggestion).toBeInViewport()
      // The editor measures its selection and positions the suggestions during idle callbacks.
      await b.page.evaluate(() => new Promise<void>((resolve) => requestIdleCallback(() => resolve())))
      await reply.press('Enter')
      await expect(reply).toHaveValue('reply fixture @parity-alice ')
      await expect
        .poll(() => reply.evaluate((element: HTMLTextAreaElement) => element.selectionStart === element.value.length))
        .toBe(true)
      await reply.press('Enter')
      await expect
        .poll(async () =>
          (await historyRecords(a.options, site, 'GHOST_CHAT_MESSAGE_LIST')).find(({ body }) =>
            body.includes('reply fixture')
          )
        )
        .toMatchObject({ atUsers: [{ userId: 'parity-alice' }], reply: { userId: 'parity-alice' } })
      await actions.click()
      await b.page.getByRole('menuitemcheckbox', { name: 'Like', exact: true }).click()
      await expect(row(b.page, 'parity formatted').getByRole('button', { name: 'Like (1)' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      await expect
        .poll(
          async () =>
            (await historyRecords(a.options, site, 'GHOST_CHAT_MESSAGE_LIST')).find(
              ({ body }) => body === '**parity formatted**'
            )?.likeUsers?.[0]?.userId
        )
        .toBe('parity-bob')
    })
    await test.step('inline image and consent for external image', async () => {
      const chooser = a.page.waitForEvent('filechooser')
      await a.page.locator('ghost-chat button:has(svg.lucide-image)').click()
      await (await chooser).setFiles(png)
      const input = a.page.locator('ghost-chat textarea')
      await expect(input).toHaveValue(/!\[Image\]\(hash:/)
      await input.press('Enter')
      await expect(b.page.locator('[data-message-id] img[alt="Image"]')).toBeVisible()
      let externalRequests = 0
      await b.context.route('https://image.ghostchat-test.example/fixture.png', (route) => {
        externalRequests++
        return route.fulfill({ contentType: 'image/png', body: png.buffer })
      })
      await sendText(a.page, '![External fixture](https://image.ghostchat-test.example/fixture.png)')
      const external = b.page.getByRole('link', { name: 'External fixture', exact: true })
      await expect(external).toBeVisible()
      expect(externalRequests).toBe(0)
      const opened = b.page.waitForEvent('popup')
      await external.click()
      const image = await opened
      await expect.poll(() => externalRequests).toBe(1)
      await image.close()
    })
    await test.step('Danmaku', async () => {
      await b.options.locator('input[type=file]').setInputFiles(png)
      await b.options.getByRole('checkbox', { name: 'Enable Danmaku' }).check()
      await b.options.getByRole('button', { name: 'Save', exact: true }).click()
      await expect
        .poll(() =>
          b.options.evaluate(async () => {
            const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
            return (await chrome.storage.sync.get('GHOST_CHAT_USER_INFO')).GHOST_CHAT_USER_INFO?.danmakuEnabled
          })
        )
        .toBe(true)
      await b.page.bringToFront()
      await b.page.reload()
      await expect(b.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
      await sendText(a.page, 'parity danmaku')
      await expect(row(b.page, 'parity danmaku')).toHaveCount(1)
      await expect(b.page.getByText('parity danmaku', { exact: true })).toHaveCount(2)
    })
    await test.step('Ghost Town actions and suggested room navigation', async () => {
      await b.options.getByRole('checkbox', { name: 'Share site activity in Global' }).check()
      await b.options.getByRole('button', { name: 'Save', exact: true }).click()
      await expect
        .poll(() =>
          b.options.evaluate(async () => {
            const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
            return (await chrome.storage.sync.get('GHOST_CHAT_USER_INFO')).GHOST_CHAT_USER_INFO?.shareDomainActivity
          })
        )
        .toBe(true)
      await openWidget(b.page, 'parity-active')
      await openWidget(a.page, 'parity-empty')
      await a.page.getByRole('tab', { name: 'Discover' }).click()
      await expect(a.page.getByRole('heading', { name: 'Active rooms' })).toBeVisible()
      const active = a.page.getByRole('button', { name: /parity-active\.ghostchat-test\.example/i })
      await expect(active).toBeVisible()
      const openActive = a.page.waitForEvent('popup')
      await active.click()
      const activePage = await openActive
      expect(new URL(activePage.url()).hostname).toBe('parity-active.ghostchat-test.example')
      await activePage.close()
      const suggested = a.page.getByRole('region', { name: 'Suggested rooms' }).getByRole('button').first()
      const host = (await suggested.innerText()).split('\n')[1].trim()
      await a.context.route(`https://${host}/**`, (route) => route.fulfill({ body: 'Suggested room test' }))
      const opened = a.page.waitForEvent('popup')
      await suggested.click()
      const room = await opened
      expect(new URL(room.url()).hostname).toBe(host)
      await room.close()
      await a.page.getByRole('tab', { name: /^(?:Chat|Website)$/ }).click()
      await expect(a.page.locator('[data-message-id]')).toHaveCount(0)
      const starter = a.page.getByRole('button', { name: 'Use a conversation starter' })
      const draft = a.page.locator('ghost-chat textarea')
      const scope = scopeControl(a.page)
      await starter.click()
      await expect(draft).toBeFocused()
      await expect(draft).not.toHaveValue('')
      const initialStarter = await draft.inputValue()
      await expect(a.page.locator('[data-message-id]')).toHaveCount(0)
      expect(await messagesInStorage(a.options, 'parity-empty', 'GHOST_CHAT_MESSAGE_LIST')).not.toContain(
        initialStarter
      )
      await draft.fill('My draft')
      await starter.click()
      await expect(draft).toHaveValue(/^My draft\n\n.+/)
      const localDraft = await draft.inputValue()
      await a.page.getByRole('button', { name: 'Discover rooms', exact: true }).click()
      await expect(a.page.getByRole('tab', { name: 'Discover' })).toHaveAttribute('aria-selected', 'true')
      await a.page.getByRole('tab', { name: /^(?:Chat|Website)$/ }).click()
      await expect(draft).toHaveValue(localDraft)
      await scope.click()
      await expect(draft).toHaveValue('')
      await expect(a.page.getByRole('button', { name: 'Join Global lobby' })).toHaveCount(0)
      await scope.click()
      await expect(draft).toHaveValue(localDraft)
      await draft.fill('My edited conversation starter')
      await draft.press('Enter')
      await expect(row(a.page, 'My edited conversation starter')).toHaveCount(1)
      await openWidget(a.page, 'parity-lobby')
      await a.page.getByRole('button', { name: /Join Global Lobby/i }).click()
      await expectGlobalScope(a.page, true)
    })
  } finally {
    await Promise.all([a.close(), b.close()])
    await signaling.close()
  }
})

async function contentWorld(session: CDPSession, extensionId: string) {
  const worlds: { id: number; origin: string; name: string }[] = []
  const onContext = ({ context }: { context: (typeof worlds)[number] }) => worlds.push(context)
  session.on('Runtime.executionContextCreated', onContext)
  await session.send('Runtime.enable')
  session.off('Runtime.executionContextCreated', onContext)
  const world = worlds.find(({ name, origin }) => origin.includes(extensionId) || name === 'GhostChat')
  if (!world) throw new Error('GhostChat content script world unavailable')
  return world.id
}

async function detachedHeapSummary(session: CDPSession) {
  const chunks: string[] = []
  const collect = ({ chunk }: { chunk: string }) => chunks.push(chunk)
  session.on('HeapProfiler.addHeapSnapshotChunk', collect)
  try {
    await session.send('HeapProfiler.takeHeapSnapshot')
  } finally {
    session.off('HeapProfiler.addHeapSnapshotChunk', collect)
  }
  const {
    snapshot,
    nodes,
    edges
  }: {
    snapshot: { meta: { node_fields: string[]; node_types: string[][]; edge_fields: string[]; edge_types: string[][] } }
    nodes: number[]
    edges: number[]
  } = JSON.parse(chunks.join(''))
  const { node_fields, node_types, edge_fields, edge_types } = snapshot.meta
  const size = node_fields.indexOf('self_size')
  const detachedness = node_fields.indexOf('detachedness')
  const edgeCount = node_fields.indexOf('edge_count')
  const target = edge_fields.indexOf('to_node')
  const native = node_types[0].indexOf('native')
  const weak = edge_types[0].indexOf('weak')
  const detached = new Set<number>()
  let shallowBytes = 0
  for (let i = 0; i < nodes.length; i += node_fields.length) {
    if (nodes[i] !== native || nodes[i + detachedness] !== 2) continue
    detached.add(i)
    shallowBytes += nodes[i + size]
  }
  const incoming: Record<string, number> = {}
  let edge = 0
  for (let i = 0; i < nodes.length; i += node_fields.length) {
    for (let j = 0; j < nodes[i + edgeCount]; j++, edge += edge_fields.length) {
      if (edges[edge] === weak || !detached.has(edges[edge + target]) || detached.has(i)) continue
      const kind = node_types[0][nodes[i]]
      incoming[kind] = (incoming[kind] ?? 0) + 1
    }
  }
  // Keep aggregate types and byte counts. The snapshot itself can contain page strings.
  return { detachedNodes: detached.size, shallowBytes, incoming }
}

test('extension-off resource control for the widget cycle fixture', async () => {
  test.skip(process.env.GHOSTCHAT_RESOURCE_CYCLES !== '1', 'Explicit resource lifecycle diagnostics')
  const browser = await chromium.launch({
    channel: process.env.GHOSTCHAT_NATIVE_BROWSER === 'chrome' ? 'chrome' : 'chromium'
  })
  const context = await browser.newContext({ viewport: { width: 1120, height: 800 }, reducedMotion: 'reduce' })
  try {
    const page = await context.newPage()
    const url = 'https://resource-widget.ghostchat-test.example/'
    await context.route(url, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Private document label</title><meta name="description" content="Private metadata"><body>GhostChat test page<button>Toggle fixture</button>'
      })
    )
    await page.goto(url)
    expect(await page.locator('ghost-chat').count()).toBe(0)
    const session = await context.newCDPSession(page)
    await session.send('Performance.enable')
    for (const phase of ['before', 'after']) {
      if (phase === 'after') {
        for (let click = 0; click < 200; click++) await page.getByRole('button', { name: 'Toggle fixture' }).click()
      }
      const { metrics } = await session.send('Performance.getMetrics')
      await session.send('HeapProfiler.collectGarbage')
      const { metrics: afterGc } = await session.send('Performance.getMetrics')
      console.log(
        JSON.stringify({
          phase,
          heap: metrics.find(({ name }) => name === 'JSHeapUsedSize')?.value,
          postGc: afterGc.find(({ name }) => name === 'JSHeapUsedSize')?.value,
          rendererListeners: metrics.find(({ name }) => name === 'JSEventListeners')?.value,
          process: await processSample([{ context }])
        })
      )
    }
    await session.detach()
  } finally {
    await browser.close()
  }
})

test('resource profile with controlled persisted history size', async () => {
  test.skip(process.env.GHOSTCHAT_RESOURCE_HISTORY !== '1', 'Explicit stored-history diagnostics')
  test.setTimeout(100_000)
  const signaling = await startSignaling(port)
  const profile = await openProfile('resource-history', { verifyWorker: true, reduceMotion: true })
  const site = 'resource-history'
  try {
    await openWidget(profile.page, site)
    const session = await profile.context.newCDPSession(profile.page)
    await session.send('Performance.enable')
    const expected = Array.from({ length: 100 }, (_, i) => 'history profile message ' + String(i).padStart(3, '0'))
    const history = async () =>
      (await messagesInStorage(profile.options, site, 'GHOST_CHAT_MESSAGE_LIST'))
        .filter((body) => expected.includes(body))
        .sort()
    const sample = async (label: string) => {
      const { metrics } = await session.send('Performance.getMetrics')
      await session.send('HeapProfiler.collectGarbage')
      const { metrics: afterGc } = await session.send('Performance.getMetrics')
      console.log(
        JSON.stringify({
          label,
          rows: (await history()).length,
          heap: metrics.find(({ name }) => name === 'JSHeapUsedSize')?.value,
          postGc: afterGc.find(({ name }) => name === 'JSHeapUsedSize')?.value,
          listeners: metrics.find(({ name }) => name === 'JSEventListeners')?.value,
          postGcListeners: afterGc.find(({ name }) => name === 'JSEventListeners')?.value
        })
      )
    }
    await sample('empty')
    for (const [i, message] of expected.entries()) {
      await sendText(profile.page, message)
      if (i + 1 === 50 || i + 1 === 100) {
        await expect.poll(history).toEqual(expected.slice(0, i + 1))
        await sample('after sends')
      }
    }
    await profile.page.reload()
    await expect(profile.page.locator('ghost-chat textarea')).toBeVisible()
    await expect(profile.page.getByText(expected[99], { exact: true })).toBeVisible()
    await expect.poll(history).toEqual(expected)
    await sample('after reload')
    await profile.page.goto('about:blank')
    await expect.poll(() => signaling.io.of('/').sockets.size).toBe(0)
    await session.detach()
  } finally {
    await profile.close()
    await signaling.close()
  }
})

test('widget mount cycles retain only current document and shadow listeners', async () => {
  test.skip(process.env.GHOSTCHAT_RESOURCE_CYCLES !== '1', 'Explicit resource lifecycle diagnostics')
  test.setTimeout(120_000)
  const signaling = await startSignaling(port)
  const profile = await openProfile('resource-widget', { reduceMotion: true, verifyWorker: true })
  try {
    await openWidget(profile.page, 'resource-widget')
    const session = await profile.context.newCDPSession(profile.page)
    await session.send('Performance.enable')
    const contextId = await contentWorld(session, profile.extensionId)
    const captureSnapshot = process.env.GHOSTCHAT_RESOURCE_SNAPSHOT === '1'
    const sampleStep = captureSnapshot ? 100 : 25
    const sample = async (label: string) => {
      const { metrics } = await session.send('Performance.getMetrics')
      const listeners = []
      for (const expression of ['document', "document.querySelector('ghost-chat').shadowRoot"]) {
        const { result } = await session.send('Runtime.evaluate', {
          contextId,
          expression,
          objectGroup: 'resource-sample'
        })
        const actual = await session.send('DOMDebugger.getEventListeners', { objectId: result.objectId! })
        listeners.push(actual.listeners.filter(({ type }) => type === 'click').length)
      }
      await session.send('Runtime.releaseObjectGroup', { objectGroup: 'resource-sample' })
      await session.send('HeapProfiler.collectGarbage')
      const { metrics: afterGc } = await session.send('Performance.getMetrics')
      const heapGraph = captureSnapshot ? await detachedHeapSummary(session) : undefined
      const { detachedNodes } = await session.send('DOM.getDetachedDomNodes')
      const detached = Object.fromEntries(
        Object.entries(Object.groupBy(detachedNodes, ({ treeNode }) => treeNode.nodeName)).map(([name, roots]) => [
          name,
          roots!.length
        ])
      )
      const metric = (name: string) => metrics.find((entry) => entry.name === name)?.value
      console.log(
        JSON.stringify({
          label,
          listeners,
          detached,
          heapGraph,
          heap: metric('JSHeapUsedSize'),
          postGc: afterGc.find(({ name }) => name === 'JSHeapUsedSize')?.value,
          rendererListeners: metric('JSEventListeners'),
          postGcListeners: afterGc.find(({ name }) => name === 'JSEventListeners')?.value,
          process: await processSample([profile])
        })
      )
      return listeners
    }
    const toggle = profile.page.locator('ghost-chat button[data-ghostchat-launcher], ghost-chat button:has(video)')
    const composer = profile.page.locator('ghost-chat textarea')
    await expect(composer).toBeVisible()
    const initial = await sample('widget open before cycles')
    expect(initial.every((count) => count > 0)).toBe(true)
    for (let cycle = 1; cycle <= 100; cycle++) {
      await toggle.click()
      await expect(composer).toHaveCount(0)
      await toggle.click()
      await expect(composer).toBeVisible()
      if (cycle % sampleStep === 0) expect.soft(await sample('widget open after ' + cycle)).toEqual(initial)
    }
    expect(signaling.io.of('/').sockets.size).toBe(1)
    await profile.page.goto('about:blank')
    await expect.poll(() => signaling.io.of('/').sockets.size).toBe(0)
    await session.detach()
  } finally {
    await profile.close()
    await signaling.close()
  }
})

test('100 scope switches and repeated reconnects release obsolete room resources', async () => {
  test.skip(process.env.GHOSTCHAT_RESOURCE_CYCLES !== '1', 'Explicit resource lifecycle diagnostics')
  test.setTimeout(230_000)
  const signaling = await startSignaling(port)
  const a = await openProfile('resource-scope-a', { reduceMotion: true, verifyWorker: true })
  const b = await openProfile('resource-scope-b', { reduceMotion: true, verifyWorker: true })
  const profiles = [a, b]
  try {
    const observers = await Promise.all(profiles.map(({ context }) => openIceObserver(context)))
    await Promise.all(profiles.map(({ page }) => openWidget(page, 'resource-scope')))
    const ready = () =>
      Promise.all(
        profiles.map(({ page }) => expect(page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 }))
      )
    const socketIds = () => [...signaling.io.of('/').sockets.keys()]
    const attached = async () => {
      await expect
        .poll(async () => {
          const samples = await Promise.all(observers.map(browserIceStates))
          return samples.map(({ transport }) => transport.current['connected'] ?? 0)
        })
        .toEqual([2, 2])
      expect(socketIds()).toHaveLength(2)
    }
    const exchange = async (payload: string) => {
      await sendText(a.page, payload)
      await expect(b.page.locator('[data-message-id]').getByText(payload, { exact: true })).toHaveCount(1)
      await expect(
        peerAcknowledgement(
          a.page.locator('[data-message-id]').filter({
            has: a.page.getByText(payload, { exact: true })
          })
        )
      ).toBeVisible()
    }
    await ready()
    await attached()
    for (let cycle = 1; cycle <= 100; cycle++) {
      await Promise.all(
        profiles.map(async ({ page }) => {
          const toggle = scopeControl(page)
          await toggle.click()
          await expectGlobalScope(page, cycle % 2 === 1)
        })
      )
      if (cycle % 10 === 0) {
        await ready()
        await attached()
        await exchange('resource checkpoint ' + cycle)
      }
    }
    for (let recovery = 1; recovery <= 8; recovery++) {
      const previous = socketIds()
      for (const socket of signaling.io.of('/').sockets.values()) socket.conn.close()
      await expect.poll(() => socketIds().filter((id) => !previous.includes(id)).length, { timeout: 15_000 }).toBe(2)
      await ready()
      await attached()
      await exchange('resource reconnect ' + recovery)
    }
    const site = 'https://resource-scope.ghostchat-test.example'
    await a.page.evaluate((url) => history.pushState(null, '', url + '/fixture-spa'), site)
    await exchange('resource after SPA')
    await Promise.all(profiles.map(({ page }) => openWidget(page, 'resource-next-origin')))
    await ready()
    await attached()
    await exchange('resource after origin switch')
    for (let spare = 0; spare < 5; spare++) {
      const page = await a.context.newPage()
      await openWidget(page, 'resource-spare')
      await expect.poll(() => socketIds().length).toBe(3)
      await page.close()
      await expect.poll(() => socketIds().length).toBe(2)
    }
    await Promise.all(profiles.map(({ page }) => page.goto('about:blank')))
    await expect.poll(() => socketIds().length).toBe(0)
    await expect
      .poll(async () => {
        const samples = await Promise.all(observers.map(browserIceStates))
        return samples.map(({ transport }) => transport.current['connected'] ?? 0)
      })
      .toEqual([0, 0])
    console.log(
      '100 scope switches, eight reconnects, SPA, origin switch and five spare tabs passed. Teardown returned to zero sockets and RTC connections.'
    )
  } finally {
    await Promise.all(profiles.map(({ close }) => close()))
    await signaling.close()
  }
})

test('Danmaku unmounts expired and disabled React roots', async () => {
  test.skip(process.env.GHOSTCHAT_RESOURCE_CYCLES !== '1', 'Explicit resource lifecycle diagnostics')
  test.setTimeout(90_000)
  const signaling = await startSignaling(port)
  const profile = await openProfile('resource-danmaku', { verifyWorker: true })
  try {
    const enable = (enabled: boolean) =>
      profile.options.evaluate(async (danmakuEnabled) => {
        const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
        const { GHOST_CHAT_USER_INFO: user } = await chrome.storage.sync.get('GHOST_CHAT_USER_INFO')
        await chrome.storage.sync.set({ GHOST_CHAT_USER_INFO: { ...user!, danmakuEnabled } })
      }, enabled)
    await enable(true)
    await openWidget(profile.page, 'resource-danmaku')
    const overlay = profile.page.locator('ghost-chat [data-danmu-container]')
    await expect(overlay).toBeAttached()
    const session = await profile.context.newCDPSession(profile.page)
    const contextId = await contentWorld(session, profile.extensionId)
    const evaluate = async (expression: string) => {
      const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
        contextId,
        expression,
        returnByValue: true
      })
      expect(exceptionDetails).toBeUndefined()
      return result.value
    }
    const sentBodies: string[] = []
    const capture = async (message: string) => {
      sentBodies.push(message)
      await sendText(profile.page, message)
      await expect(overlay.getByText(message, { exact: true })).toBeVisible()
      expect(
        await evaluate(
          "globalThis.resourceDanmakuNode = document.querySelector('ghost-chat').shadowRoot.querySelector('[data-danmu-container]').firstElementChild; Object.keys(resourceDanmakuNode).some(key => key.startsWith('__reactContainer$') && !!resourceDanmakuNode[key])"
        )
      ).toBe(true)
    }
    const remainsMounted = () =>
      evaluate(
        "Object.keys(resourceDanmakuNode).some(key => key.startsWith('__reactContainer$') && !!resourceDanmakuNode[key])"
      )
    await capture('resource expiry')
    await expect.poll(() => evaluate('resourceDanmakuNode.isConnected'), { timeout: 16_000 }).toBe(false)
    const expired = await remainsMounted()
    await evaluate('delete globalThis.resourceDanmakuNode')
    await capture('resource disable')
    await enable(false)
    await expect(overlay).toHaveCount(0)
    const disabled = await remainsMounted()
    await evaluate('delete globalThis.resourceDanmakuNode')
    const timerTrace = await traceTimers(profile.context)
    // The exact package is idle here, with the profile still mounted and Danmaku disabled.
    await new Promise((resolve) => setTimeout(resolve, 600))
    const disabledTimers = await timerTrace()
    console.log(JSON.stringify({ expired, disabled, disabledTimers }))
    expect({ expired, disabled }).toEqual({ expired: false, disabled: false })
    for (let index = 1; index <= 12; index++) {
      await enable(true)
      await expect(overlay).toBeAttached()
      await capture('resource toggle ' + index)
      await enable(false)
      await expect(overlay).toHaveCount(0)
      expect(await remainsMounted()).toBe(false)
      await evaluate('delete globalThis.resourceDanmakuNode')
    }
    await enable(true)
    await expect(overlay).toBeAttached()
    sentBodies.push('resource re-enabled')
    await sendText(profile.page, 'resource re-enabled')
    await expect(overlay.getByText('resource re-enabled', { exact: true })).toBeVisible()
    await expect
      .poll(async () => {
        const messages = await messagesInStorage(profile.options, 'resource-danmaku', 'GHOST_CHAT_MESSAGE_LIST')
        return messages.filter((message) => sentBodies.includes(message)).sort()
      })
      .toEqual(sentBodies.toSorted())
    await profile.page.goto('about:blank')
    await expect.poll(() => signaling.io.of('/').sockets.size).toBe(0)
    await session.detach()
  } finally {
    await profile.close()
    await signaling.close()
  }
})

test('away presence appears after browser inactivity and clears on interaction', async () => {
  test.skip(process.env.GHOSTCHAT_PARITY !== '1', 'Explicit browser feature acceptance')
  test.setTimeout(345_000)
  const signaling = await startSignaling(port)
  const a = await openProfile('away-sender')
  const b = await openProfile('away-observer')
  try {
    await Promise.all([openWidget(a.page, 'away'), openWidget(b.page, 'away')])
    await expect(b.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
    const composer = a.page.locator('ghost-chat textarea')
    await composer.click()
    const started = Date.now()
    const presence = b.page.getByRole('button', { name: /^\d+ (?:person|people) here$/ })
    await presence.click()
    const away = b.page.getByText('(Away)', { exact: true })
    await expect(away).toHaveCount(0)
    await expect(away).toBeVisible({ timeout: 315_000 })
    expect(Date.now() - started).toBeGreaterThanOrEqual(299_000)
    await composer.click()
    await expect(away).toHaveCount(0)
  } finally {
    await Promise.all([a.close(), b.close()])
    await signaling.close()
  }
})

test('browser freeze and service worker restart preserve recovery and history', async () => {
  test.skip(process.env.GHOSTCHAT_LIFECYCLE !== '1', 'Explicit Chromium lifecycle test')
  test.setTimeout(90_000)
  const signaling = await startSignaling(port)
  const a = await openProfile('lifecycle-a', { bfcache: true })
  const b = await openProfile('lifecycle-b')
  try {
    await a.page.addInitScript(() => {
      addEventListener('pageshow', (event) => {
        ;(window as typeof window & { ghostchatTestBFCache?: boolean }).ghostchatTestBFCache = event.persisted
      })
    })
    await Promise.all([openWidget(a.page, 'lifecycle'), openWidget(b.page, 'lifecycle')])
    await expect(a.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
    await sendText(b.page, 'before Chromium freeze')
    await expect(a.page.getByText('before Chromium freeze', { exact: true })).toHaveCount(1)
    const cdp = await a.context.newCDPSession(a.page)
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' })
    try {
      for (const socket of signaling.io.of('/').sockets.values()) socket.conn.close()
      await expect.poll(() => signaling.io.of('/').sockets.size).toBeLessThan(2)
    } finally {
      await cdp.send('Page.setWebLifecycleState', { state: 'active' })
    }
    await expect(a.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
    await sendText(a.page, 'after Chromium resume')
    await expect(b.page.getByText('after Chromium resume', { exact: true })).toHaveCount(1)
    await expect(peerAcknowledgement(a.page).last()).toBeVisible()
    await cdp.send('ServiceWorker.enable')
    await cdp.send('ServiceWorker.stopAllWorkers')
    await openWidget(a.page, 'lifecycle')
    await expect(a.page.getByText('before Chromium freeze', { exact: true })).toHaveCount(1)
    await expect(a.page.getByText('after Chromium resume', { exact: true })).toHaveCount(1)
    await a.context.setOffline(true)
    await expect(a.page.getByText(/^(?:Offline|P2P Offline)$/)).toBeVisible()
    await a.context.setOffline(false)
    await expect(a.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
    await a.page.goto('https://lifecycle-away.ghostchat-test.example/')
    await a.page.evaluate(() => {
      setTimeout(() => history.back(), 0)
    })
    await expect
      .poll(() => a.page.evaluate(() => location.hostname).catch(() => ''))
      .toBe('lifecycle.ghostchat-test.example')
    await expect(a.page.getByText(/^(?:Connected|P2P Ready)$/)).toBeVisible({ timeout: 25_000 })
    await sendText(b.page, 'after offline and back navigation')
    await expect(a.page.getByText('after offline and back navigation', { exact: true })).toHaveCount(1)
    const restoredFromCache = await a.page.evaluate(
      () => (window as typeof window & { ghostchatTestBFCache?: boolean }).ghostchatTestBFCache === true
    )
    const notRestored = await a.page.evaluate(() => {
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming & {
        notRestoredReasons?: { reasons?: { reason: string }[] }
      }
      return navigation.notRestoredReasons?.reasons?.map(({ reason }) => reason) ?? []
    })
    console.log('Chromium lifecycle checks', { restoredFromCache, notRestored })
    expect(restoredFromCache).toBe(true)
  } finally {
    await Promise.all([a.close(), b.close()])
    await signaling.close()
  }
})

test('unanswered history requests show a recoverable state and retain the saved record', async () => {
  test.skip(process.env.GHOSTCHAT_LIFECYCLE !== '1', 'Explicit background failure test')
  test.setTimeout(90_000)
  const signaling = await startSignaling(port)
  const profile = await openProfile('history-timeout')
  const site = 'history-timeout'
  const key = 'GHOST_CHAT_MESSAGE_LIST'
  const message = 'history to retain'
  try {
    await openWidget(profile.page, site)
    await expect(profile.page.getByText(/^(?:Waiting for peers|P2P Waiting Peer)$/)).toBeVisible()
    await sendText(profile.page, message)
    await expect.poll(() => messagesInStorage(profile.options, site, key)).toContain(message)
    await profile.worker.evaluate((historyKey) => {
      const get = IDBObjectStore.prototype.get
      IDBObjectStore.prototype.get = function (key) {
        if (key === historyKey) return {} as IDBRequest
        return get.call(this, key)
      }
    }, `https://${site}.ghostchat-test.example:${key}`)
    await profile.page.reload()
    await expect(
      profile.page.getByText('Chat history unavailable. Reload this page to retry.', { exact: true })
    ).toBeVisible({ timeout: 40_000 })
    expect(await messagesInStorage(profile.options, site, key)).toContain(message)
    const cdp = await profile.context.newCDPSession(profile.page)
    await cdp.send('ServiceWorker.enable')
    await cdp.send('ServiceWorker.stopAllWorkers')
    await cdp.detach()
    await profile.page.reload()
    await expect(profile.page.getByText(message, { exact: true })).toHaveCount(1)
    await expect(
      profile.page.getByText('Chat history unavailable. Reload this page to retry.', { exact: true })
    ).toHaveCount(0)
  } finally {
    await Promise.all([profile.close(), signaling.close()])
  }
})

interface EvidenceHistory {
  scope: 'local' | 'global'
  count: number
  mixed: boolean
}

async function seedEvidenceHistory(options: Page, hostname: string, histories: EvidenceHistory[], authorId: string) {
  const origin = `https://${hostname}.ghostchat-test.example`
  const time = Date.now() - 60_000
  const icon = (await readFile(join(extension, 'icons/icon-48.png'))).toString('base64')
  const records = histories.map(({ scope, count, mixed }) => {
    const messages = Array.from({ length: count }, (_, index) => {
      const id = `fixture-${scope}-${index}`
      const ours = index % 9 < 3 || (count === 10 && index === 8) || (count === 12 && index >= 8)
      const author = ours ? authorId : index % 7 < 4 ? 'Noa' : 'Eli'
      const paired = index === count - 1
      const body =
        mixed && index % 80 === 55
          ? `Studio note ${scope} ${index} · reference image\n\n![Fixture icon](data:image/png;base64,${icon})`
          : index % 7 === 2
            ? `**Studio note ${scope} ${index}**\n\nThe draft layout is ready for review. \`variation B\` has the latest details.`
            : `Studio note ${scope} ${index} · the sample is ready for review.`
      return {
        id,
        type: 'normal',
        userId: author,
        username: ours ? 'Mira' : author,
        userAvatar: '',
        body,
        sendTime: time - (count - index) * 3_000,
        receiveTime: time - (count - index) * 3_000,
        roomScope: scope,
        ...(scope === 'global'
          ? {
              fromInfo: {
                origin: 'https://studio.example',
                hostname: 'studio.example',
                href: 'https://studio.example',
                title: 'Studio'
              }
            }
          : {}),
        ...(ours && scope === 'local'
          ? {
              delivery:
                index === count - 2
                  ? 'unconfirmed'
                  : count === 12 && index === 8
                    ? 'sending'
                    : count === 12 && index === 9
                      ? 'local'
                      : 'acknowledged'
            }
          : {}),
        atUsers: mixed && index % 19 === 5 ? [{ userId: authorId, username: 'Mira', positions: [[0, 4]] }] : [],
        likeUsers: mixed && index % 11 === 2 ? [{ userId: 'Noa', username: 'Noa', userAvatar: '' }] : [],
        hateUsers: [],
        ...(index > 12 && (paired || (mixed && index % 17 === 0))
          ? {
              reply: {
                id: `fixture-${scope}-${paired ? 2 : index - 10}`,
                userId: authorId,
                username: 'Mira',
                userAvatar: '',
                body: 'Earlier review notes'
              }
            }
          : {})
      }
    })
    const key = scope === 'local' ? 'GHOST_CHAT_MESSAGE_LIST' : 'GHOST_CHAT_GLOBAL_MESSAGE_LIST'
    return { key, value: { version: 1, migrated: true, entries: messages } }
  })
  await options.evaluate(
    async ({ origin, records }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('ghostchat')
        request.onerror = () => reject(request.error)
        request.onupgradeneeded = () => request.result.createObjectStore('history-v1')
        request.onsuccess = () => {
          const db = request.result
          const transaction = db.transaction('history-v1', 'readwrite')
          const store = transaction.objectStore('history-v1')
          for (const { key, value } of records) store.put(value, `${origin}:${key}`)
          transaction.oncomplete = () => {
            db.close()
            resolve()
          }
          transaction.onerror = () => {
            db.close()
            reject(transaction.error)
          }
        }
      })
    },
    { origin, records }
  )
  return records.map(({ key, value }) => ({
    key,
    bytes: Buffer.byteLength(JSON.stringify(value)),
    records: value.entries.length
  }))
}

test('measure populated history in the installed extension', async () => {
  test.skip(process.env.GHOSTCHAT_POLISH_MEASURE !== '1', 'Explicit long-history benchmark')
  test.setTimeout(480_000)
  const loops = Number(process.env.GHOSTCHAT_POLISH_REPEATS ?? '3')
  const signaling = await startSignaling(port)
  try {
    for (const mixed of [false, true]) {
      for (const scenario of [
        { scope: 'local', count: 100 },
        { scope: 'local', count: 1_000 },
        { scope: 'local', count: 5_000 },
        { scope: 'global', count: 100 },
        { scope: 'global', count: 500 }
      ] as const) {
        for (let iteration = 1; iteration <= loops; iteration++) {
          const name = 'evidence-user'
          const hostname = 'history-evidence'
          const profile = await openProfile(name, { reduceMotion: true })
          try {
            const fixtures = await seedEvidenceHistory(profile.options, hostname, [{ ...scenario, mixed }], name)
            const page = profile.page
            await page.setViewportSize({ width: 480, height: 800 })
            await page.addInitScript(() => {
              const stats = { sum: 0, max: 0, count: 0 }
              Object.assign(window, { historyLongTasks: stats })
              new PerformanceObserver((batch) => {
                for (const { duration } of batch.getEntries()) {
                  stats.sum += duration
                  stats.max = Math.max(stats.max, duration)
                  stats.count++
                }
              }).observe({ type: 'longtask', buffered: true })
            })
            const cdp = await profile.context.newCDPSession(page)
            await cdp.send('Performance.enable')
            const take = async () =>
              Object.fromEntries(
                (await cdp.send('Performance.getMetrics')).metrics
                  .filter(({ name }) => ['Nodes', 'JSEventListeners', 'JSHeapUsedSize', 'TaskDuration'].includes(name))
                  .map(({ name, value }) => [name, value])
              )
            const last = page.locator(`[data-message-id="fixture-${scenario.scope}-${scenario.count - 1}"]`)
            const composer = page.getByRole('textbox', { name: /Message to/ })
            const list = page.getByRole('region', { name: 'Chat history' })
            const toggle = scopeControl(page)
            const firstStart = performance.now()
            await openWidget(page, hostname)
            const composerMs = performance.now() - firstStart
            if (scenario.scope === 'global') await toggle.click()
            await expect(last).toBeVisible({ timeout: 45_000 })
            const openMs = performance.now() - firstStart
            const firstSample = await take()
            const replyStart = performance.now()
            await last.getByRole('button', { name: /Mira Earlier review notes/ }).click()
            await expect(page.locator(`[data-message-id="fixture-${scenario.scope}-2"]`)).toBeInViewport()
            const replyMs = performance.now() - replyStart
            const scroll = await list.evaluate(async (el) => {
              const start = performance.now()
              let previous = start
              let maxFrameMs = 0
              let slowFrames = 0
              for (let i = 0; i < 12; i++) {
                const time = await new Promise<number>((resolve) => requestAnimationFrame(resolve))
                maxFrameMs = Math.max(maxFrameMs, time - previous)
                if (time - previous > 34) slowFrames++
                previous = time
                el.scrollTop += 180
              }
              return { totalMs: performance.now() - start, maxFrameMs, slowFrames }
            })
            const inputStart = performance.now()
            await composer.fill('Measuring the draft')
            const inputMs = performance.now() - inputStart
            await composer.fill('')
            const beforeSwitch = performance.now()
            await toggle.click()
            await expectGlobalScope(page, scenario.scope === 'local')
            await toggle.click()
            await expect(composer).toBeVisible()
            const scopeRoundtripMs = performance.now() - beforeSwitch
            const latest = page.getByRole('button', { name: 'Latest messages', exact: true })
            if (await latest.isVisible()) await latest.click()
            await expect(last).toBeVisible({ timeout: 45_000 })
            const resizeStart = performance.now()
            await page.setViewportSize({ width: 390, height: 800 })
            await expect(composer).toBeInViewport()
            await page.setViewportSize({ width: 480, height: 800 })
            await expect(composer).toBeInViewport()
            const resizeMs = performance.now() - resizeStart
            const reloadStart = performance.now()
            await page.reload({ waitUntil: 'domcontentloaded' })
            await expect(composer).toBeVisible({ timeout: 45_000 })
            if (scenario.scope === 'global') await toggle.click()
            await expect(last).toBeVisible({ timeout: 45_000 })
            const reloadMs = performance.now() - reloadStart
            const longTasks = await page.evaluate(
              () => (window as Window & { historyLongTasks?: unknown }).historyLongTasks
            )
            const normal = await take()
            await cdp.send('HeapProfiler.collectGarbage')
            const afterGc = await take()
            const rendered = await page.locator('[data-message-id]').count()
            const persisted = await historyRecords(profile.options, hostname, fixtures[0]!.key)
            console.log(
              'HISTORY_BENCH ' +
                JSON.stringify({
                  scenario,
                  mixed,
                  iteration,
                  fixtureBytes: fixtures[0]!.bytes,
                  fixtureRecords: fixtures[0]!.records,
                  persisted: persisted.length,
                  persistedBytes: Buffer.byteLength(JSON.stringify(persisted)),
                  composerMs,
                  openMs,
                  replyMs,
                  scroll,
                  inputMs,
                  scopeRoundtripMs,
                  resizeMs,
                  reloadMs,
                  longTasks,
                  rendered,
                  firstSample,
                  normal,
                  afterGc,
                  profileProcess: await processSample([profile])
                })
            )
            await cdp.detach()
          } finally {
            await profile.close()
          }
        }
      }
    }
  } finally {
    await signaling.close()
  }
})

test('capture matching final-polish browser views', async () => {
  const phase = process.env.GHOSTCHAT_POLISH_VISUAL
  test.skip(phase !== 'before' && phase !== 'after', 'Explicit visual evidence task')
  test.setTimeout(240_000)
  const folder = resolve('.output/final-polish/visuals', phase!)
  await mkdir(folder, { recursive: true })
  const signaling = await startSignaling(port)
  try {
    const experience = process.env.GHOSTCHAT_EXPERIENCE_VISUAL === '1'
    const viewports = [320, 360, 390, 480, 768, 1280]
    const cases = experience
      ? viewports.flatMap((width) => (['light', 'dark'] as const).map((theme) => [width, theme] as const))
      : ([
          [320, 'light'],
          [390, 'light'],
          [480, 'dark'],
          [1280, 'dark']
        ] as const)
    for (const [width, theme] of cases) {
      const recording = experience && phase === 'after' && width === 480 && theme === 'dark'
      const mira = await openProfile('Mira', {
        reduceMotion: !recording,
        recordVideo: recording ? resolve(folder, 'recordings') : undefined
      })
      try {
        const noa = await openProfile('Noa', { reduceMotion: true })
        try {
          await mira.options.evaluate(async (themeMode) => {
            const api = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
            const { GHOST_CHAT_USER_INFO } = await api.storage.sync.get('GHOST_CHAT_USER_INFO')
            await api.storage.sync.set({ GHOST_CHAT_USER_INFO: { ...GHOST_CHAT_USER_INFO!, themeMode } })
          }, theme)
          await mira.page.setViewportSize({ width, height: 800 })
          const key = experience ? `${width}-${theme}` : String(width)
          const shot = (name: string, page = mira.page) =>
            page.screenshot({ path: join(folder, `${key}-${name}.png`), animations: 'disabled' })
          for (const profile of [mira, noa]) {
            await profile.context.route('https://*.ghostchat-test.example/**', (route) =>
              route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Studio notes</title>' })
            )
          }
          if (experience) {
            await mira.page.goto('https://studio-notes.ghostchat-test.example/')
            await expect(mira.page.getByRole('button', { name: 'Open GhostChat' })).toBeVisible()
            await shot('launcher')
          }
          await openWidget(mira.page, 'studio-notes')
          await expect(mira.page.getByText('Waiting for peers', { exact: true })).toBeVisible()
          await openWidget(noa.page, 'studio-notes')
          await expect(mira.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
          const messageRows = (page: Page) => page.locator('[data-message-id]')
          for (const [from, to, body] of [
            [noa, mira, 'The studio notes are ready.'],
            [noa, mira, 'The darker cover is my favorite.'],
            [mira, noa, 'Agreed. Let’s use that cover.'],
            [mira, noa, 'I’ll add the review notes today.']
          ] as const) {
            await sendText(from.page, body)
            await expect(messageRows(to.page).getByText(body, { exact: true })).toBeVisible()
          }
          const composer = mira.page.getByRole('textbox', { name: /Message to/ })
          await composer.fill('I’ll share the link shortly.')
          await composer.blur()
          await mira.page.mouse.move(2, 4)
          await shot('active')
          const actions = messageRows(mira.page)
            .getByRole('button', { name: /Actions for message from Noa/ })
            .last()
          await actions.focus()
          await actions.press('ArrowDown')
          await expect(mira.page.getByRole('menuitem', { name: 'Reply' })).toBeVisible()
          await shot('actions')
          await mira.page.keyboard.press('Escape')
          await composer.fill('')
          for (const profile of [mira, noa]) {
            await scopeControl(profile.page).click()
          }
          await expect(mira.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
          await sendText(noa.page, 'The next review starts tomorrow.')
          await expect(messageRows(mira.page).getByText('The next review starts tomorrow.')).toBeVisible()
          await shot('global')
          await openWidget(mira.page, 'quiet-studio')
          await expect(mira.page.getByRole('heading', { name: 'It’s quiet here' })).toBeVisible({ timeout: 20_000 })
          await shot('quiet')
          await mira.page.getByRole('button', { name: /Browse rooms|Discover rooms/ }).click()
          await expect(mira.page.getByRole('tab', { name: 'Discover' })).toHaveAttribute('aria-selected', 'true')
          await shot('discover')
          await seedEvidenceHistory(
            mira.options,
            'delivery-studio',
            [{ scope: 'local', count: 10, mixed: false }],
            'Mira'
          )
          await openWidget(mira.page, 'delivery-studio')
          await expect(mira.page.getByText('Delivery unconfirmed', { exact: true })).toBeVisible()
          await shot('delivery')
          if (experience) {
            const panel = mira.page.getByRole('region', { name: 'GhostChat panel' })
            const fits = await panel.evaluate((el) => {
              const box = el.getBoundingClientRect()
              return box.x >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight
            })
            expect(fits).toBe(true)
            await mira.context.setOffline(true)
            await expect(mira.page.getByText('Offline', { exact: true })).toBeVisible()
            await shot('offline')
            await mira.context.setOffline(false)
            await mira.options.setViewportSize({ width, height: 800 })
            await mira.options.reload()
            await expect(mira.options.getByRole('heading', { name: 'GhostChat settings' })).toBeVisible()
            await shot('settings', mira.options)
            await mira.options.getByRole('link', { name: 'Nearby', exact: true }).click()
            await shot('nearby-selection', mira.options)
          }
          const video = mira.page.video()
          if (video) {
            await mira.page.close()
            await video.saveAs(join(folder, 'experience-walkthrough.webm'))
          }
        } finally {
          await noa.close()
        }
      } finally {
        await mira.close()
      }
    }
  } finally {
    await signaling.close()
  }
})

test('delivery details and message controls support pointer, touch, zoom and keyboard', async () => {
  const signaling = await startSignaling(port)
  try {
    for (const hasTouch of [false, true]) {
      const profile = await openProfile('delivery-check', { hasTouch, reduceMotion: true })
      try {
        const site = 'delivery-controls'
        await seedEvidenceHistory(
          profile.options,
          site,
          [{ scope: 'local', count: 12, mixed: false }],
          'delivery-check'
        )
        const { page } = profile
        await page.setViewportSize({ width: 390, height: 800 })
        await openWidget(page, site)
        const row = (index: number) => page.locator(`[data-message-id="fixture-local-${index}"]`)
        await expect(row(8).getByRole('img', { name: 'Sending…' })).toBeVisible()
        await expect(row(9).getByText('Local only', { exact: true })).toBeVisible()
        await expect(row(10).getByText('Delivery unconfirmed', { exact: true })).toBeVisible()
        await expect(peerAcknowledgement(row(11))).toBeVisible()
        await expect(page.locator('[data-ghostchat-delivery-announcements]')).toBeEmpty()
        await expect(row(11).getByText('Received by a peer', { exact: true })).toHaveCount(0)
        const trigger = row(11).getByRole('button', { name: 'Actions for your message' })
        if (hasTouch) {
          await expect(trigger).toHaveCSS('opacity', '1')
          await trigger.tap()
        } else {
          const bounds = await row(11).boundingBox()
          await page.mouse.move(0, 0)
          await expect(trigger).toHaveCSS('opacity', '0')
          await row(11).hover()
          await expect(trigger).toHaveCSS('opacity', '1')
          expect(await row(11).boundingBox()).toEqual(bounds)
          await page.mouse.move(0, 0)
          await trigger.focus()
          await expect(trigger).toHaveCSS('opacity', '1')
          await trigger.press('ArrowDown')
        }
        const menu = page.getByRole('menu', { name: 'Actions for your message' })
        await expect(menu).toHaveAccessibleDescription('At least one peer accepted this message.')
        await expect(trigger).toHaveCSS('opacity', '1')
        await menu.getByRole('menuitem', { name: 'Reply', exact: true }).focus()
        await page.keyboard.press('Escape')
        await expect(menu).toHaveCount(0)
        await expect(trigger).toBeFocused()
        if (!hasTouch) {
          const factor = await profile.options.evaluate(async (origin) => {
            const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
            const [tab] = await chrome.tabs.query({ url: origin + '/*' })
            if (!tab?.id) throw new Error('Zoom test tab missing')
            await chrome.tabs.setZoom(tab.id, 1.25)
            return chrome.tabs.getZoom(tab.id)
          }, `https://${site}.ghostchat-test.example`)
          expect(factor).toBe(1.25)
          await expect(page.getByRole('textbox', { name: /Message to delivery-controls/ })).toBeInViewport()
          await expect(page.getByRole('button', { name: 'Site signals' })).toBeInViewport()
        }
      } finally {
        await profile.close()
      }
    }
  } finally {
    await signaling.close()
  }
})

test('long history follows new messages without losing the older reading position', async () => {
  const signaling = await startSignaling(port)
  const reader = await openProfile('long-reader', { reduceMotion: true })
  const writer = await openProfile('long-writer', { reduceMotion: true })
  try {
    const site = 'populated-lifecycle'
    await seedEvidenceHistory(reader.options, site, [{ scope: 'local', count: 1000, mixed: true }], 'long-reader')
    await reader.page.setViewportSize({ width: 480, height: 800 })
    await openWidget(reader.page, site)
    const latest = reader.page.locator('[data-message-id="fixture-local-999"]')
    await expect(latest).toBeInViewport()
    const reading = reader.page.getByRole('region', { name: 'Chat history' })
    const profileStart = await processSample([reader])
    await openWidget(writer.page, site)
    await expect(reader.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 25_000 })
    const beforeFollow = performance.now()
    await sendText(writer.page, 'New arrival while following')
    await expect(reader.page.getByText('New arrival while following', { exact: true })).toBeInViewport()
    const followMs = performance.now() - beforeFollow
    await latest.getByRole('button', { name: /Mira Earlier review notes/ }).click()
    const old = reader.page.locator('[data-message-id="fixture-local-2"]')
    await expect(old).toBeInViewport()
    const offset = (await old.boundingBox())!.y
    const beforeReading = performance.now()
    await sendText(writer.page, 'New arrival while reading above')
    await expect
      .poll(async () => messagesInStorage(reader.options, site, 'GHOST_CHAT_MESSAGE_LIST'))
      .toContain('New arrival while reading above')
    const readingMs = performance.now() - beforeReading
    await expect(old).toBeInViewport()
    await expect.poll(async () => Math.abs((await old.boundingBox())!.y - offset)).toBeLessThanOrEqual(3)
    await scopeControl(reader.page).click()
    await scopeControl(reader.page).click()
    await expect(old).toBeInViewport()
    const jump = reader.page.getByRole('button', { name: 'Latest messages', exact: true })
    await jump.click()
    await expect(reader.page.getByText('New arrival while reading above', { exact: true })).toBeInViewport()
    await reader.page.setViewportSize({ width: 390, height: 800 })
    await expect(reading).toBeInViewport()
    await expect(reader.page.getByText('New arrival while reading above', { exact: true })).toBeInViewport()
    for (let cycle = 0; cycle < 4; cycle++) {
      await reader.page.getByRole('button', { name: 'Close GhostChat' }).click()
      await expect(reading).toHaveCount(0)
      await reader.page.getByRole('button', { name: 'Open GhostChat' }).click()
      const scope = scopeControl(reader.page)
      await scope.click()
      await scope.click()
      await expect(reader.page.getByText('New arrival while reading above', { exact: true })).toBeInViewport()
    }
    const extra = await reader.context.newPage()
    await extra.goto(`https://${site}.ghostchat-test.example/extra`)
    await extra.close()
    await expect.poll(() => signaling.io.of('/').sockets.size).toBe(2)
    expect(await messagesInStorage(reader.options, site, 'GHOST_CHAT_MESSAGE_LIST')).toContain(
      'New arrival while reading above'
    )
    console.log(
      'HISTORY_LIFECYCLE ' +
        JSON.stringify({ followMs, readingMs, before: profileStart, after: await processSample([reader]) })
    )
  } finally {
    await Promise.all([reader.close(), writer.close()])
    await signaling.close()
  }
})

test('a starter creates no message packet or notification until the user sends', async () => {
  test.skip(process.env.GHOSTCHAT_PARITY !== '1', 'Explicit two-profile starter regression')
  const signaling = await startSignaling(port)
  const sender = await openProfile('starter-sender')
  const receiver = await openProfile('starter-receiver')
  try {
    await receiver.options.evaluate(async () => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
      const { GHOST_CHAT_USER_INFO } = await chrome.storage.sync.get('GHOST_CHAT_USER_INFO')
      await chrome.storage.sync.set({
        GHOST_CHAT_USER_INFO: { ...GHOST_CHAT_USER_INFO!, notificationEnabled: true, notificationType: 'all' }
      })
    })
    const site = 'draft-preflight'
    await openWidget(sender.page, site)
    await expect(sender.page.getByRole('heading', { name: 'It’s quiet here' })).toBeVisible()
    await openWidget(receiver.page, site)
    await expect(sender.page.getByRole('heading', { name: 'Start the conversation' })).toBeVisible()
    const session = await sender.context.newCDPSession(sender.page)
    const contextId = await contentWorld(session, sender.extensionId)
    await session.send('Runtime.evaluate', {
      contextId,
      expression: `(() => {
        const packetBodies = [];
        globalThis.ghostchatTestPackets = packetBodies;
        const original = RTCDataChannel.prototype.send;
        RTCDataChannel.prototype.send = function (value) {
          if (typeof value === 'string') packetBodies.push(value);
          else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
            packetBodies.push(new TextDecoder().decode(value));
          }
          return original.call(this, value);
        };
      })()`
    })
    const notifications = () =>
      receiver.options.evaluate(async () => {
        const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
        const ids = await new Promise<string[]>((resolve) => {
          chrome.notifications.getAll((items) => resolve(Object.keys(items)))
        })
        return ids.filter((id) => id.startsWith('ghostchat-message:'))
      })
    const outgoing = async (body: string) => {
      const result = await session.send('Runtime.evaluate', {
        contextId,
        returnByValue: true,
        expression: `globalThis.ghostchatTestPackets.filter(payload => payload.includes(${JSON.stringify(body)})).length`
      })
      return result.result.value
    }
    await receiver.options.bringToFront()
    const composer = sender.page.getByRole('textbox', { name: /Message to/ })
    await sender.page.getByRole('button', { name: 'Use a conversation starter' }).click()
    await expect(composer).toBeFocused()
    const draft = await composer.inputValue()
    expect(draft.length).toBeGreaterThan(0)
    expect(await outgoing(draft)).toBe(0)
    expect(await messagesInStorage(sender.options, site, 'GHOST_CHAT_MESSAGE_LIST')).not.toContain(draft)
    expect(await notifications()).toEqual([])
    await expect(receiver.page.locator('[data-message-id]')).toHaveCount(0)

    await composer.fill('User approved the editable draft')
    await composer.press('Enter')
    await expect(receiver.page.locator('[data-message-id]').getByText('User approved the editable draft')).toHaveCount(
      1
    )
    await expect.poll(() => outgoing('User approved the editable draft')).toBeGreaterThan(0)
    await expect.poll(notifications).toHaveLength(1)
    await session.detach()
  } finally {
    await Promise.all([sender.close(), receiver.close()])
    await signaling.close()
  }
})

test('private network waits for consent and keeps its identity in extension IndexedDB', async () => {
  const profile = await openProfile('private-off-by-default')
  try {
    const options = profile.options
    const relayRequests: string[] = []
    options.on('websocket', (socket) => relayRequests.push(socket.url()))
    const disclosure = options.getByText('Experimental private network', { exact: true })
    await expect(options.getByRole('button', { name: 'Show my public key' })).toBeHidden()
    await disclosure.focus()
    await options.keyboard.press('Enter')
    await options.getByRole('button', { name: 'Show my public key' }).click()
    const key = await options.getByLabel('Your public key').inputValue()
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    await options.reload()
    await expect(options.getByRole('button', { name: 'Show my public key' })).toBeHidden()
    await disclosure.click()
    await options.getByRole('button', { name: 'Show my public key' }).click()
    await expect(options.getByLabel('Your public key')).toHaveValue(key)
    expect(relayRequests).toEqual([])
    const persistedKeys = await options.evaluate(async () => {
      const api = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
      return [...Object.keys(await api.storage.local.get()), ...Object.keys(await api.storage.sync.get())]
    })
    expect(persistedKeys.some((key) => /private.?key|experimental-private/i.test(key))).toBe(false)
  } finally {
    await profile.close()
  }
})

test('private network uses live WebRTC and independent public relays with authenticated receipts', async () => {
  test.skip(process.env.GHOSTCHAT_DECENTRALIZED !== '1', 'Requires exact candidate and live public services')
  test.setTimeout(105_000)
  const a = await openProfile('decentralized-a', { verifyWorker: true })
  try {
    const b = await openProfile('decentralized-b', { verifyWorker: true })
    try {
      const pages = [a.options, b.options]
      const keys: string[] = []
      for (const page of pages) {
        await page.getByText('Experimental private network', { exact: true }).click()
        await page.getByRole('button', { name: 'Show my public key' }).click()
        keys.push(await page.getByLabel('Your public key').inputValue())
      }
      const setPeer = async (page: Page, index: number, mode: string) => {
        await page.getByLabel('Peer public key').fill(keys[1 - index]!)
        await page.getByLabel('Transport').selectOption(mode)
        await page.getByRole('button', { name: 'Start private session' }).click()
      }
      const stop = (page: Page) => page.getByRole('button', { name: 'Stop private session' }).click()
      const send = async (page: Page, text: string) => {
        await page.getByLabel('Private message', { exact: true }).fill(text)
        await page.getByRole('button', { name: 'Send private message' }).click()
      }
      const entry = (page: Page, text: string) =>
        page.getByRole('list', { name: 'Private messages' }).getByRole('listitem').filter({ hasText: text })
      const exchange = async (from: Page, to: Page, path: 'Nostr' | 'WebRTC') => {
        const text = 'synthetic ' + crypto.randomUUID()
        const started = performance.now()
        await send(from, text)
        await expect(entry(to, text)).toContainText('Received via ' + path, { timeout: 15_000 })
        await expect(entry(from, text)).toContainText('Delivered via ' + path, { timeout: 15_000 })
        await expect(entry(to, text)).toHaveCount(1)
        console.log('Private message recipient receipt', path, Math.round(performance.now() - started), 'ms')
        return text
      }
      const direct = (page: Page) =>
        expect(page.getByText('WebRTC · channel ready', { exact: true })).toBeVisible({ timeout: 25_000 })
      const subscribed = (page: Page, host: string) =>
        expect(page.getByText(host + ' · subscribed', { exact: true })).toBeVisible({ timeout: 15_000 })

      // WebRTC-only data channel over the actual Artico endpoint.
      await setPeer(a.options, 0, 'webrtc')
      await setPeer(b.options, 1, 'webrtc')
      await Promise.all(pages.map(direct))
      await exchange(a.options, b.options, 'WebRTC')
      await exchange(b.options, a.options, 'WebRTC')
      await Promise.all(pages.map(stop))

      // Nostr status stays unconfirmed when an actual relay accepts a ciphertext with no live recipient.
      await setPeer(a.options, 0, 'nostr')
      await Promise.all(['nos.lol', 'nostr.oxtr.dev'].map((host) => subscribed(a.options, host)))
      const noRecipient = 'synthetic without recipient ' + crypto.randomUUID()
      await send(a.options, noRecipient)
      await expect(entry(a.options, noRecipient)).toContainText('Accepted by relay', { timeout: 12_000 })
      await expect(entry(a.options, noRecipient)).toContainText('Delivery unconfirmed', { timeout: 25_000 })
      await setPeer(b.options, 1, 'nostr')
      await Promise.all(['nos.lol', 'nostr.oxtr.dev'].map((host) => subscribed(b.options, host)))
      const bothRelays = await exchange(a.options, b.options, 'Nostr')
      await exchange(b.options, a.options, 'Nostr')
      await expect(entry(b.options, bothRelays)).toHaveCount(1)
      await Promise.all(pages.map(stop))

      // Hybrid still prefers the actual WebRTC channel when both peers have it.
      await setPeer(a.options, 0, 'hybrid')
      await setPeer(b.options, 1, 'hybrid')
      await Promise.all(pages.map(direct))
      await exchange(a.options, b.options, 'WebRTC')
      // Preserve the live data channel but drop the receiver's direct private receipt.
      await b.options.evaluate(() => {
        const original = RTCDataChannel.prototype.send
        RTCDataChannel.prototype.send = function (data: string | Blob | ArrayBuffer | ArrayBufferView) {
          if (typeof data === 'string' && JSON.parse(data).message?.type === 'PrivateEnvelope') return
          return Reflect.apply(original, this, [data])
        }
      })
      const replay = 'synthetic direct receipt loss ' + crypto.randomUUID()
      await send(a.options, replay)
      await expect(entry(b.options, replay)).toContainText('Received via WebRTC')
      await expect(entry(a.options, replay)).toContainText('Delivered via Nostr', { timeout: 15_000 })
      await expect(entry(b.options, replay)).toHaveCount(1)
      console.log('Dropped direct receipt recovered via real relays without rendering a duplicate')
      await Promise.all(pages.map(stop))

      // Locally induce Artico and one relay failure. All remaining relay traffic is public WSS.
      const failedSockets = { artico: 0, relay: 0 }
      await a.options.routeWebSocket(/0\.artico\.dev/, (socket) => {
        failedSockets.artico++
        void socket.close()
      })
      await a.options.routeWebSocket(/nos\.lol/, (socket) => {
        failedSockets.relay++
        void socket.close()
      })
      // WebSocket routing installs its hook at document startup.
      await a.options.reload()
      await a.options.getByText('Experimental private network', { exact: true }).click()
      await a.options.getByRole('button', { name: 'Show my public key' }).click()
      await expect(a.options.getByLabel('Your public key')).toHaveValue(keys[0]!)
      await a.options.getByLabel('Transport').selectOption('hybrid')
      await b.options.getByLabel('Transport').selectOption('nostr')
      await a.options.getByRole('checkbox', { name: 'relay.ditto.pub' }).uncheck()
      await b.options.getByRole('checkbox', { name: 'nos.lol' }).uncheck()
      await setPeer(a.options, 0, 'hybrid')
      await setPeer(b.options, 1, 'nostr')
      await Promise.all(pages.map((page) => subscribed(page, 'nostr.oxtr.dev')))
      await exchange(a.options, b.options, 'Nostr')
      await exchange(b.options, a.options, 'Nostr')
      expect(failedSockets.artico).toBeGreaterThan(0)
      expect(failedSockets.relay).toBeGreaterThan(0)
      console.log('Induced failures observed', failedSockets)
      await a.options.getByText('Experimental private network', { exact: true }).click()
      await expect(a.options.getByRole('button', { name: 'Stop private session' })).toBeHidden()
    } finally {
      await b.close()
    }
  } finally {
    await a.close()
  }
})

test('private relay soak and browser network recovery', async () => {
  const minutes = Number(process.env.GHOSTCHAT_RELAY_SOAK_MINUTES ?? 0)
  test.skip(!Number.isInteger(minutes) || minutes < 1 || minutes > 60, 'Set GHOSTCHAT_RELAY_SOAK_MINUTES (1–60)')
  test.setTimeout(minutes * 60_000 + 70_000)
  const a = await openProfile('soak-a')
  try {
    const b = await openProfile('soak-b')
    try {
      const profiles = [a, b]
      const pages = profiles.map(({ options }) => options)
      const keys = await Promise.all(
        pages.map(async (page) => {
          await page.getByText('Experimental private network', { exact: true }).click()
          await page.getByRole('button', { name: 'Show my public key' }).click()
          return page.getByLabel('Your public key').inputValue()
        })
      )
      const ready = (page: Page) =>
        expect(page.getByText('nostr.oxtr.dev · subscribed', { exact: true })).toBeVisible({ timeout: 15_000 })
      await Promise.all(
        pages.map(async (page, index) => {
          await page.getByLabel('Peer public key').fill(keys[1 - index]!)
          await page.getByLabel('Transport').selectOption('nostr')
          await page.getByRole('checkbox', { name: 'relay.ditto.pub' }).uncheck()
          await page.getByRole('button', { name: 'Start private session' }).click()
          await ready(page)
        })
      )
      const entry = (page: Page, text: string) =>
        page.getByRole('list', { name: 'Private messages' }).getByRole('listitem').filter({ hasText: text })
      const send = async (from: Page, text: string) => {
        await from.getByLabel('Private message', { exact: true }).fill(text)
        await from.getByRole('button', { name: 'Send private message' }).click()
      }
      const acknowledge = async (from: Page, to: Page, text: string) => {
        await expect(entry(from, text)).toContainText('Delivered via Nostr', { timeout: 15_000 })
        await expect(entry(to, text)).toHaveCount(1)
      }

      const before = await processSample(profiles)
      for (let minute = 0; minute <= minutes; minute++) {
        if (minute > 0) await new Promise((resume) => setTimeout(resume, 60_000))
        const from = pages[minute % 2]!
        const to = pages[1 - (minute % 2)]!
        const text = 'synthetic soak ' + crypto.randomUUID()
        const started = performance.now()
        await send(from, text)
        await acknowledge(from, to, text)
        console.log('SOAK_RECEIPT', { minute, elapsedMs: Math.round(performance.now() - started) })
      }
      const after = await processSample(profiles)
      console.log('SOAK_RESOURCES', JSON.stringify({ before, after }))

      await a.context.setOffline(true)
      await expect(a.options.getByText('nostr.oxtr.dev · offline', { exact: true })).toBeVisible()
      const offlineText = 'synthetic offline queue ' + crypto.randomUUID()
      await send(a.options, offlineText)
      await expect(entry(a.options, offlineText)).toContainText('Waiting for recipient')
      await a.context.setOffline(false)
      await ready(a.options)
      await acknowledge(a.options, b.options, offlineText)
      console.log('Queued synthetic message recovered over live WSS after browser offline to online')
    } finally {
      await b.close()
    }
  } finally {
    await a.close()
  }
})

test('room fallback consent is off by default and requires the extension settings page', async () => {
  const profile = await openProfile('consent')
  try {
    await openWidget(profile.page, 'consent')
    await profile.page.getByRole('button', { name: 'Room options' }).click()
    await profile.page.getByRole('menuitem', { name: 'Connection privacy' }).click()
    const button = profile.page.getByRole('button', { name: 'Manage connection fallback' })
    await expect(profile.page.getByText('This room uses direct connections.')).toBeVisible()
    await expect(profile.page.getByRole('checkbox', { name: 'Allow connection fallback in this room' })).toHaveCount(0)
    await profile.page.getByText('Connection diagnostics', { exact: true }).click()
    await expect(profile.page.getByText('WebRTC v2 / Nostr Unified v1', { exact: true })).toBeVisible()
    await profile.context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await profile.page.getByRole('button', { name: 'Copy diagnostics', exact: true }).click()
    await expect(profile.page.getByText('Copied redacted diagnostics.', { exact: true })).toBeVisible()
    const report = JSON.parse(await profile.page.evaluate(() => navigator.clipboard.readText()))
    expect(report).toMatchObject({ room: '[redacted]', relayAuthorization: 'off', scope: 'Website' })
    expect(JSON.stringify(report)).not.toMatch(
      /ghostchat-test\.example|fixture-secret|private-fragment|candidate:|(?:\d{1,3}\.){3}\d{1,3}/i
    )
    await profile.page.getByText('Connection diagnostics', { exact: true }).click()
    const open = profile.context.pages().length
    await button.evaluate((element) => (element as HTMLButtonElement).click())
    expect(profile.context.pages().length).toBe(open)
    const [options] = await Promise.all([profile.context.waitForEvent('page'), button.click()])
    expect(new URL(options.url()).protocol).toBe('chrome-extension:')
    const checkbox = options.getByRole('checkbox', { name: 'Allow connection fallback in this room' })
    await expect(checkbox).toBeEnabled()
    await expect(checkbox).not.toBeChecked()
    await checkbox.evaluate((input) => (input as HTMLInputElement).click())
    await expect(checkbox).not.toBeChecked()
    const values = await profile.options.evaluate(async () => {
      const api = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
      return Object.keys(await api.storage.local.get()).filter((key) => key.startsWith('ghostchat.relay-consent.v1:'))
    })
    expect(values).toEqual([])
  } finally {
    await profile.close()
  }
})

async function auditRoomSockets(worker: Awaited<ReturnType<typeof openProfile>>['worker']) {
  await worker.evaluate(() => {
    const runtime = globalThis as typeof globalThis & { roomEvidence?: string[] }
    runtime.roomEvidence = []
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string') runtime.roomEvidence!.push(data)
      return send.call(this, data)
    }
  })
  return () =>
    worker.evaluate(
      () =>
        (globalThis as typeof globalThis & { roomEvidence?: string[] }).roomEvidence?.map((row) => JSON.parse(row)) ??
        []
    )
}

async function changeRoomFallback(profile: Awaited<ReturnType<typeof openProfile>>, enabled: boolean) {
  const { page, context } = profile
  const button = page.getByRole('button', { name: 'Manage connection fallback' })
  if (!(await button.isVisible())) {
    await page.getByRole('button', { name: 'Room options' }).click()
    await page.getByRole('menuitem', { name: 'Connection privacy' }).click()
  }
  const [settings] = await Promise.all([context.waitForEvent('page'), button.click()])
  try {
    const choice = settings.getByRole('checkbox', { name: 'Allow connection fallback in this room' })
    await expect(choice).toBeEnabled()
    await expect(choice).toBeChecked({ checked: !enabled })
    await choice.click()
    await expect(choice).toBeChecked({ checked: enabled })
  } finally {
    await settings.close()
  }
}

test('exact unified Website and Global across live WebRTC and relays', async () => {
  test.skip(process.env.GHOSTCHAT_UNIFIED_LIVE !== '1', 'Uses the exact candidate and live public relays')
  test.setTimeout(130_000)
  const room = 'unified-' + crypto.randomUUID().slice(0, 10) + '.net'
  const hostnames = [room, 'app.' + room, 'www.' + room]
  const profiles: Awaited<ReturnType<typeof openProfile>>[] = []
  try {
    profiles.push(await openProfile('direct-a', { blockedHosts: ['relay.ditto.pub'] }))
    profiles.push(await openProfile('direct-b'))
    profiles.push(await openProfile('relay-c', { blockedHosts: ['0.artico.dev', 'nostr.oxtr.dev'] }))
    const [a, b, c] = profiles as [(typeof profiles)[number], (typeof profiles)[number], (typeof profiles)[number]]
    const sockets = await Promise.all(profiles.map(({ worker }) => auditRoomSockets(worker)))
    await Promise.all(
      profiles.map(async (profile, index) => {
        const hostname = hostnames[index]!
        await profile.context.route('https://' + hostname + '/**', (route) =>
          route.fulfill({
            body: '<!doctype html><title>Unified smoke synthetic page</title>',
            headers: { 'Content-Security-Policy': "connect-src 'none'" },
            contentType: 'text/html'
          })
        )
        await openWidgetAt(profile.page, hostname)
        await expect(profile.page.getByRole('button', { name: 'Room options' })).toBeVisible()
      })
    )
    expect(await sockets[0]!()).toEqual([])
    await expect(a.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 20_000 })
    const row = (page: Page, body: string) => page.locator('[data-message-id]').filter({ hasText: body })
    const exactReceipt = (page: Page, body: string) => peerAcknowledgement(row(page, body)).last()
    await Promise.all(profiles.map((profile) => changeRoomFallback(profile, true)))
    await expect(c.page.getByRole('button', { name: '3 people here', exact: true })).toBeVisible({ timeout: 35_000 })
    await expect(a.page.getByRole('button', { name: '3 people here', exact: true })).toBeVisible({ timeout: 15_000 })

    const messages = (frames: unknown[][]) =>
      frames.filter(([type, event]) => type === 'EVENT' && (event as { kind?: number }).kind === 1059)
    const subscribedKeys = (frames: unknown[][]) =>
      frames.flatMap(([type, , filter]) => (type === 'REQ' ? ((filter as { '#p'?: string[] })['#p'] ?? []) : []))
    const relayOnlyKeys = new Set(subscribedKeys(await sockets[2]!()))
    expect(relayOnlyKeys.size).toBe(1)
    const initial = 'synthetic mixed website ' + crypto.randomUUID()
    await sendText(a.page, initial)
    for (const peer of [b, c]) await expect(row(peer.page, initial)).toHaveCount(1, { timeout: 18_000 })
    await expect(exactReceipt(a.page, initial)).toBeVisible({ timeout: 20_000 })
    const recipients = new Set(
      messages(await sockets[0]!()).flatMap(([, event]) =>
        (event as { tags: string[][] }).tags.filter(([name]) => name === 'p').map(([, key]) => key)
      )
    )
    expect(recipients).toEqual(relayOnlyKeys)
    const returnText = 'synthetic relay return ' + crypto.randomUUID()
    await sendText(c.page, returnText)
    for (const peer of [a, b]) await expect(row(peer.page, returnText)).toHaveCount(1, { timeout: 18_000 })
    await expect(exactReceipt(c.page, returnText)).toBeVisible({ timeout: 20_000 })
    const siteFrames = await sockets[0]!()
    expect(messages(siteFrames).length).toBeGreaterThan(0)
    expect(JSON.stringify(siteFrames)).not.toContain(room)
    expect(JSON.stringify(siteFrames)).not.toContain(initial)
    console.log('Live Website delivery across apex, app, www, one receiver without Artico')

    await changeRoomFallback(c, false)
    await c.page.reload()
    await expect(c.page.getByRole('button', { name: 'Room options' })).toBeVisible({ timeout: 15_000 })
    await expect(row(c.page, initial)).toHaveCount(1)
    for (const { page } of profiles) await scopeControl(page).click()
    await Promise.all(profiles.map((profile) => changeRoomFallback(profile, true)))
    // Global is shared with other live clients. Verify our exact recipients below.
    await expect.poll(() => onlineCount(c.page), { timeout: 35_000 }).toBeGreaterThanOrEqual(3)
    const global = 'synthetic mixed global ' + crypto.randomUUID()
    await sendText(c.page, global)
    for (const peer of [a, b]) await expect(row(peer.page, global)).toHaveCount(1, { timeout: 20_000 })
    await expect(exactReceipt(c.page, global)).toBeVisible({ timeout: 20_000 })
    expect(JSON.stringify(await sockets[2]!())).not.toContain(room)
    console.log('Live Global delivery with independent consent and no current-site metadata')
  } finally {
    await Promise.all(profiles.map((profile) => profile.close()))
  }
})

test('a live relay send waits for discovery and recovers a disconnected relay port', async () => {
  test.skip(process.env.GHOSTCHAT_UNIFIED_LIVE !== '1', 'Uses the exact candidate and live public relays')
  const impairedIce = process.env.GHOSTCHAT_LIVE_ICE_FAILURE === '1'
  if (impairedIce)
    expect(process.env.GHOSTCHAT_TURN_FILE, 'Point at an unreachable relay-only TURN fixture').toBeTruthy()
  test.setTimeout(70_000)
  const blockedHosts = impairedIce ? [] : ['0.artico.dev']
  const a = await openProfile('queued-relay-a', { blockedHosts })
  const b = await openProfile('queued-relay-b', { blockedHosts })
  const room = 'queued-relay-' + crypto.randomUUID().slice(0, 10)
  try {
    await a.worker.evaluate(() => {
      const worker = globalThis as typeof globalThis & {
        chrome: typeof Browser
        testRelayPorts: Browser.runtime.Port[]
      }
      worker.testRelayPorts = []
      worker.chrome.runtime.onConnect.addListener((port) => {
        if (port.name === 'ghostchat.room-relay.v1') worker.testRelayPorts.push(port)
      })
    })
    await openWidget(a.page, room)
    await expect(a.page.getByRole('button', { name: 'Review fallback' })).toBeVisible({ timeout: 15_000 })
    await changeRoomFallback(a, true)
    const body = 'Synthetic send before recipient discovery'
    const started = performance.now()
    await sendText(a.page, body)
    const sent = a.page.locator('[data-message-id]').filter({ hasText: body })
    await expect(sent.getByRole('img', { name: 'Sending…' })).toBeVisible()
    await new Promise((resume) => setTimeout(resume, 5_000))
    await expect(peerAcknowledgement(sent)).toHaveCount(0)
    await a.worker.evaluate(() => {
      const worker = globalThis as typeof globalThis & { testRelayPorts: Browser.runtime.Port[] }
      worker.testRelayPorts.at(-1)!.disconnect()
    })
    const disconnectedAt = performance.now()
    await expect
      .poll(() =>
        a.worker.evaluate(() => {
          const worker = globalThis as typeof globalThis & { testRelayPorts: Browser.runtime.Port[] }
          return worker.testRelayPorts.length
        })
      )
      .toBe(2)
    const portRecoveryMs = Math.round(performance.now() - disconnectedAt)
    await openWidget(b.page, room)
    await changeRoomFallback(b, true)
    await expect(b.page.locator('[data-message-id]').getByText(body, { exact: true })).toHaveCount(1, {
      timeout: 24_000
    })
    await expect(peerAcknowledgement(sent)).toBeVisible({ timeout: 24_000 })
    await a.page.getByText('Connection diagnostics', { exact: true }).click()
    const diagnostics = a.page.getByText('Active transport', { exact: true }).locator('xpath=following-sibling::dd[1]')
    await expect(diagnostics).toHaveText('Nostr')
    console.log(
      'LIVE_RELAY_QUEUED',
      JSON.stringify({
        impairment: impairedIce ? 'ICE' : 'Artico',
        portRecoveryMs,
        acknowledgedMs: Math.round(performance.now() - started)
      })
    )
    await a.page.getByText('Connection diagnostics', { exact: true }).click()
    await sendText(b.page, 'Synthetic relay return ACK')
    await expect(a.page.locator('[data-message-id]').getByText('Synthetic relay return ACK')).toHaveCount(1, {
      timeout: 20_000
    })
    await expect(
      peerAcknowledgement(b.page.locator('[data-message-id]').filter({ hasText: 'Synthetic relay return ACK' }))
    ).toBeVisible({ timeout: 20_000 })
  } finally {
    await Promise.all([a.close(), b.close()])
  }
})

test('live rooms with disjoint relay sets keep delivery unconfirmed', async () => {
  test.skip(process.env.GHOSTCHAT_UNIFIED_LIVE !== '1', 'Requires live public relays and DNS isolation')
  test.setTimeout(60_000)
  const profiles: Awaited<ReturnType<typeof openProfile>>[] = []
  try {
    profiles.push(
      await openProfile('disjoint-a', { blockedHosts: ['0.artico.dev', 'nostr.oxtr.dev', 'relay.ditto.pub'] })
    )
    profiles.push(await openProfile('disjoint-b', { blockedHosts: ['0.artico.dev', 'nos.lol', 'nostr.oxtr.dev'] }))
    const room = 'disjoint-' + crypto.randomUUID().slice(0, 10)
    const taps = await Promise.all(profiles.map(({ worker }) => auditRoomSockets(worker)))
    for (const profile of profiles) {
      await openWidget(profile.page, room)
      await changeRoomFallback(profile, true)
    }
    for (const tap of taps) {
      await expect
        .poll(
          async () =>
            (await tap()).some(
              ([kind, event]: unknown[]) => kind === 'EVENT' && (event as { kind?: number }).kind === 20627
            ),
          { timeout: 12_000 }
        )
        .toBe(true)
    }
    const [a, b] = profiles
    const value = 'synthetic no overlap ' + crypto.randomUUID()
    await sendText(a!.page, value)
    await expect(
      a!.page.locator('[data-message-id]').filter({ hasText: value }).getByText('Delivery unconfirmed')
    ).toBeVisible({
      timeout: 32_000
    })
    await expect(b!.page.locator('[data-message-id]').filter({ hasText: value })).toHaveCount(0)
    await expect(a!.page.getByText('Connected', { exact: true })).toHaveCount(0)
    await expect(b!.page.getByText('Connected', { exact: true })).toHaveCount(0)
    console.log('Each profile advertised to its own public relay; no peer or delivery was invented')
  } finally {
    await Promise.all(profiles.map((profile) => profile.close()))
  }
})

test('unified relay room stays connected with a shared connection budget', async () => {
  const directOnly = process.env.GHOSTCHAT_SOAK_DIRECT === '1'
  const minutes = Number(process.env.GHOSTCHAT_UNIFIED_SOAK ?? 0)
  test.skip(!Number.isInteger(minutes) || minutes < 1 || minutes > 60, 'Set GHOSTCHAT_UNIFIED_SOAK (1–60)')
  test.setTimeout(minutes * 60_000 + 100_000)
  const profiles: Awaited<ReturnType<typeof openProfile>>[] = []
  try {
    const blockedHosts = directOnly ? [] : ['0.artico.dev']
    profiles.push(await openProfile('unified-soak-a', { blockedHosts }))
    profiles.push(await openProfile('unified-soak-b', { blockedHosts }))
    const [a, b] = profiles as [(typeof profiles)[number], (typeof profiles)[number]]
    const room = 'unified-soak-' + crypto.randomUUID().slice(0, 10)
    await a.worker.evaluate(() => {
      const runtime = globalThis as typeof globalThis & { testSockets?: Map<string, WebSocket> }
      runtime.testSockets = new Map()
      const send = WebSocket.prototype.send
      WebSocket.prototype.send = function (data) {
        runtime.testSockets!.set(this.url, this)
        return send.call(this, data)
      }
    })
    for (const profile of profiles) {
      await openWidget(profile.page, room)
      if (!directOnly) await changeRoomFallback(profile, true)
    }
    for (const { page } of profiles)
      await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 22_000 })
    const extra = await a.context.newPage()
    await openWidget(extra, room)
    await expect(extra.getByText('Connected', { exact: true })).toBeVisible({ timeout: 22_000 })
    const connectionCount = () =>
      a.worker.evaluate(() => {
        const runtime = globalThis as typeof globalThis & { testSockets?: Map<string, WebSocket> }
        return [...(runtime.testSockets?.values() ?? [])].filter((socket) => socket.readyState === WebSocket.OPEN)
          .length
      })
    const pool = await connectionCount()
    if (directOnly) expect(pool).toBe(0)
    else {
      expect(pool).toBeGreaterThanOrEqual(2)
      expect(pool).toBeLessThanOrEqual(3)
    }
    const before = await processSample(profiles)
    for (let minute = 0; minute <= minutes; minute++) {
      if (minute) await new Promise((resume) => setTimeout(resume, 60_000))
      if (!directOnly && minute === 1) {
        const disconnectedAt = performance.now()
        await a.worker.evaluate(() => {
          const runtime = globalThis as typeof globalThis & {
            testSockets?: Map<string, WebSocket>
            closedRelay?: WebSocket
          }
          runtime.closedRelay = runtime.testSockets?.get('wss://nos.lol/')
          if (runtime.closedRelay?.readyState !== WebSocket.OPEN) throw new Error('Expected a live nos.lol connection')
          runtime.closedRelay.close()
        })
        await expect
          .poll(
            () =>
              a.worker.evaluate(() => {
                const runtime = globalThis as typeof globalThis & {
                  testSockets?: Map<string, WebSocket>
                  closedRelay?: WebSocket
                }
                const socket = runtime.testSockets?.get('wss://nos.lol/')
                return socket?.readyState === WebSocket.OPEN && socket !== runtime.closedRelay
              }),
            { timeout: 22_000 }
          )
          .toBe(true)
        console.log('LIVE_RELAY_SOCKET_RECOVERY', Math.round(performance.now() - disconnectedAt))
      }
      const from = minute % 2 ? b : a
      const to = minute % 2 ? a : b
      const value = 'synthetic unified soak ' + crypto.randomUUID()
      const started = performance.now()
      await sendText(from.page, value)
      await expect(to.page.locator('[data-message-id]').filter({ hasText: value })).toHaveCount(1, { timeout: 17_000 })
      await expect(peerAcknowledgement(from.page.locator('[data-message-id]').filter({ hasText: value }))).toBeVisible({
        timeout: 18_000
      })
      console.log('UNIFIED_SOAK_RECEIPT', { minute, elapsedMs: Math.round(performance.now() - started) })
    }
    const after = await processSample(profiles)
    expect(await connectionCount()).toBeLessThanOrEqual(3)
    console.log(
      'UNIFIED_SOAK_RESOURCES',
      JSON.stringify({ before, after, socketsBefore: pool, socketsAfter: await connectionCount() })
    )
  } finally {
    await Promise.all(profiles.map((profile) => profile.close()))
  }
})

async function openNearbyFrame(page: Page) {
  await page.getByRole('tab', { name: 'Nearby', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'Nearby', exact: true })).toHaveAttribute('aria-selected', 'true')
  const url = /^(?:chrome|moz)-extension:\/\/[^/]+\/nearby-widget\.html#widget=/
  await expect.poll(() => page.frame({ url }) !== null).toBe(true)
  const frame = page.frame({ url })!
  await expect(frame.getByRole('heading', { name: 'Active rooms', exact: true })).toBeVisible()
  return frame
}

async function chooseNearbyPlace(frame: Frame, place: string, query = place.split(',')[0]!) {
  const browse = frame.getByRole('button', { name: 'Browse places', exact: true })
  if (await browse.isVisible()) await browse.click()
  await frame.getByRole('searchbox', { name: 'Find a place' }).fill(query)
  await frame.getByRole('button', { name: `Join ${place}`, exact: true }).click()
  await expect(frame.getByRole('heading', { name: place })).toBeFocused()
}

test('Nearby city selection joins the wide public room and stays separate from Website chat', async () => {
  test.skip(baseline, 'Older package does not have inline Nearby')
  const user = await openProfile('nearby-privacy')
  try {
    await user.worker.evaluate(() => {
      Object.assign(globalThis, {
        WebSocket: class extends EventTarget {
          readyState = 3
          close() {}
        }
      })
    })
    const { page, context, options } = user
    await page.setViewportSize({ width: 390, height: 740 })
    await openWidget(page, 'room-a')
    const websiteDraft = page.locator('ghost-chat textarea')
    await websiteDraft.fill('Draft in Website only')
    await expect(websiteDraft).toBeFocused()
    await expect(websiteDraft).toHaveCSS('outline-style', 'none')
    await expect(page.locator('ghost-chat .gc-composer')).toHaveCSS('outline-style', 'none')
    const tabCount = context.pages().length
    const nearby = await openNearbyFrame(page)
    expect(context.pages()).toHaveLength(tabCount)
    await expect(nearby.getByRole('log', { name: 'Nearby messages' })).toHaveCount(0)
    const evidence = process.env.GHOSTCHAT_NEARBY_EVIDENCE
    if (evidence) {
      await mkdir(evidence, { recursive: true })
      await page
        .getByRole('region', { name: 'GhostChat panel' })
        .screenshot({ path: join(evidence, 'nearby-search-390.png') })
    }
    const permission = () =>
      options.evaluate(async () => {
        const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
        return chrome.permissions.contains({ permissions: ['geolocation'] })
      })
    expect(await permission()).toBe(false)
    await nearby.getByRole('button', { name: 'Browse places', exact: true }).click()
    const search = nearby.getByRole('searchbox', { name: 'Find a place' })
    for (const query of ['İstanbul', 'Turkey']) {
      await search.fill(query)
      await expect(nearby.getByRole('button', { name: 'Join Istanbul, Türkiye' })).toBeVisible()
    }
    await expect(search).toBeFocused()
    await expect(search).toHaveCSS('outline-style', 'none')
    const choice = nearby.getByRole('button', { name: 'Join Istanbul, Türkiye' })
    await expect(choice).toHaveAccessibleDescription(/Public servers can see the area and your IP/)
    await choice.evaluate((button) => {
      if (button instanceof HTMLElement) button.click()
    })
    await expect(nearby.getByRole('log', { name: 'Nearby messages' })).toHaveCount(0)
    await chooseNearbyPlace(nearby, 'Istanbul, Türkiye')
    await expect(nearby.getByRole('log', { name: 'Nearby messages' })).toBeVisible()
    await expect(nearby.locator('header').getByText('Wide region', { exact: true })).toBeVisible()
    await expect(nearby.getByRole('button', { name: 'Join Nearby' })).toHaveCount(0)
    expect(await permission()).toBe(false)
    const publicDraft = nearby.getByRole('textbox', { name: 'Nearby message' })
    await publicDraft.fill('Unsent Nearby draft')
    await expect(publicDraft).toBeFocused()
    await expect(publicDraft).toHaveCSS('outline-style', 'none')
    await expect(nearby.locator('.gc-composer')).toHaveCSS('outline-style', 'none')
    await page.emulateMedia({ forcedColors: 'active' })
    await expect(publicDraft).toHaveCSS('outline-style', 'solid')
    await page.emulateMedia({ forcedColors: 'none' })
    await publicDraft.fill('')
    if (evidence) {
      await page
        .getByRole('region', { name: 'GhostChat panel' })
        .screenshot({ path: join(evidence, 'nearby-wide-390.png') })
    }
    await page.setViewportSize({ width: 320, height: 590 })
    await page.getByRole('button', { name: 'Close GhostChat' }).press('Shift+F10')
    await page.getByRole('button', { name: 'Use dark theme' }).click()
    await expect(page.getByRole('region', { name: 'GhostChat panel' })).toHaveCSS('color-scheme', 'dark')
    await expect(nearby.locator('main')).toHaveCSS('color-scheme', 'dark')
    await expect(nearby.getByRole('button', { name: 'Leave' })).toBeInViewport({ ratio: 1 })
    expect(await nearby.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (evidence) {
      await page
        .getByRole('region', { name: 'GhostChat panel' })
        .screenshot({ path: join(evidence, 'nearby-dark-320.png') })
    }
    await nearby.getByText('Room settings', { exact: true }).click()
    await expect(nearby.getByRole('radio', { name: 'Wide region' })).toBeChecked()
    await nearby.getByRole('button', { name: 'Save place' }).click()
    await expect(nearby.getByRole('button', { name: 'Save place' })).toHaveAttribute('aria-pressed', 'true')
    await nearby.getByRole('button', { name: 'Leave' }).click()
    await expect(nearby.getByRole('heading', { name: 'Active rooms' })).toBeFocused()
    expect(
      await page.evaluate(() => document.querySelector('ghost-chat')?.shadowRoot?.querySelector('iframe') ?? null)
    ).toBeNull()

    // A page can load the public shell, but only extension-created frames can mount the UI.
    const untrustedUrl = new URL('/nearby-widget.html#widget=00000000-0000-0000-0000-000000000000', options.url()).href
    await page.evaluate((src) => {
      const frame = document.createElement('iframe')
      frame.src = src
      document.body.append(frame)
    }, untrustedUrl)
    await expect.poll(() => page.frame({ url: untrustedUrl }) !== null).toBe(true)
    const unauthorized = page.frame({ url: untrustedUrl })!.locator('#root')
    await expect(unauthorized).toHaveAttribute('data-access', 'denied')
    await expect(unauthorized).toBeEmpty()

    await page.getByRole('tab', { name: 'Website' }).click()
    await expect(page.locator('ghost-chat textarea')).toHaveValue('Draft in Website only')
    await expect.poll(() => nearby.isDetached()).toBe(true)
  } finally {
    await user.close()
  }
})

test('Nearby handles sites with restrictive frame policies', async () => {
  test.skip(baseline, 'Older package does not have inline Nearby')
  const profile = await openProfile('nearby-restrictive-frame')
  try {
    await profile.context.route('https://nearby-strict.ghostchat-test.example/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        headers: { 'Content-Security-Policy': "frame-src 'none'" },
        body: '<!doctype html><title>Restricted frames</title><body>Nearby frame policy</body>'
      })
    )
    await openWidget(profile.page, 'nearby-strict')
    await openNearbyFrame(profile.page)
  } finally {
    await profile.close()
  }
})

test('Active rooms shares a read-only scan and restores the exact room transcript on reentry', async () => {
  // One scan intentionally runs through the ten-second initial sampling phase.
  test.setTimeout(60_000)
  test.skip(baseline, 'Older package does not have Active rooms')
  const profile = await openProfile('nearby-activity')
  try {
    const now = Math.floor(Date.now() / 1000)
    const author = generateSecretKey()
    const message = signNearby('6g', author, now - 300, { text: 'Fixture', name: '', manual: true })
    await profile.worker.evaluate(
      ({ events, refreshed, late }) => {
        const tracker = {
          created: 0,
          open: 0,
          published: 0,
          refresh: false,
          historyFilters: [] as { since: number; limit: number; kinds: number[] }[],
          regions: [] as string[],
          joinedRegions: [] as string[]
        }
        const liveSubscribers = new Set<(value: unknown) => void>()
        class FixtureSocket extends EventTarget {
          static OPEN = 1
          readyState = 0
          private liveSubscriber?: (value: unknown) => void

          constructor() {
            super()
            tracker.created++
            queueMicrotask(() => {
              if (this.readyState !== 0) return
              this.readyState = FixtureSocket.OPEN
              tracker.open++
              this.dispatchEvent(new Event('open'))
            })
          }

          send(raw: string) {
            const [type, id, filter] = JSON.parse(raw)
            if (type === 'EVENT') {
              tracker.published++
              queueMicrotask(() => {
                this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(['OK', id.id, true, '']) }))
              })
            }
            if (type !== 'REQ') return
            const regions = filter['#g'] as string[] | undefined
            const isActivity = id.startsWith('bitchat-activity-')
            if (isActivity) {
              tracker.regions.push(...(regions ?? []))
              tracker.historyFilters.push({ since: filter.since, limit: filter.limit, kinds: filter.kinds })
            } else if (id === 'bitchat-nearby') tracker.joinedRegions.push(...(regions ?? []))
            else return
            const response = (value: unknown) => {
              this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) }))
            }
            if (isActivity && filter.kinds.includes(late.kind) && (!regions || regions.includes('6g'))) {
              this.liveSubscriber = response
              liveSubscribers.add(response)
            }
            queueMicrotask(() => {
              if (isActivity) {
                for (const event of tracker.refresh ? [refreshed] : events) {
                  if (filter.kinds.includes(event.kind) && (!regions || regions.includes(event.tags[0]![1]!))) {
                    response(['EVENT', id, event])
                  }
                }
              }
              response(['EOSE', id])
            })
          }

          close() {
            if (this.readyState === FixtureSocket.OPEN) tracker.open--
            if (this.liveSubscriber) liveSubscribers.delete(this.liveSubscriber)
            this.readyState = 3
            this.dispatchEvent(new Event('close'))
          }
        }
        Object.assign(globalThis, {
          activityTracker: tracker,
          emitLateNearbyMessage() {
            for (const receive of liveSubscribers) {
              receive(['EVENT', `bitchat-activity-${late.kind}`, late])
              receive(['EVENT', `bitchat-activity-${late.kind}`, late])
            }
          },
          WebSocket: FixtureSocket
        })
      },
      {
        events: [
          message,
          message,
          signNearby('6g', author, now),
          signNearby('6gyf', author, now, { text: 'Metro conversation', name: '', manual: true }),
          signNearby('gc', generateSecretKey(), now),
          signNearby('gc', generateSecretKey(), now)
        ],
        refreshed: signNearby('6g', generateSecretKey(), now, { text: 'New writer', name: '', manual: true }),
        late: signNearby('6g', generateSecretKey(), now, { text: 'Late writer', name: '', manual: true })
      }
    )
    const tracker = () =>
      profile.worker.evaluate(() => {
        const state = globalThis as typeof globalThis & {
          activityTracker: {
            created: number
            open: number
            published: number
            historyFilters: { since: number; limit: number; kinds: number[] }[]
            regions: string[]
            joinedRegions: string[]
          }
        }
        return state.activityTracker
      })

    await openWidget(profile.page, 'activity-first')
    expect((await tracker()).created).toBe(0)
    const first = await openNearbyFrame(profile.page)
    const list = first.getByRole('list', { name: 'Rooms with recent messages' })
    await expect(list.getByRole('button').first()).toContainText('São Paulo')
    await expect(list.getByRole('button').first()).toContainText('1 writer · 1 identity seen')
    await expect(list.getByRole('button')).toHaveCount(2)
    const checkIns = first.getByRole('list', { name: 'Rooms with recent check-ins' })
    await expect(checkIns.getByRole('button', { name: /^London/ })).toContainText('Check-ins · 2 identities seen')
    await expect(list.getByRole('button', { name: /São Paulo.*Metro area/ })).toBeVisible()
    const afterStart = await tracker()
    expect(afterStart.open).toBeGreaterThan(0)
    expect(afterStart.created).toBeLessThanOrEqual(6)
    expect(afterStart.regions).toEqual([])
    expect(afterStart.historyFilters.length).toBeGreaterThan(0)
    expect(new Set(afterStart.historyFilters.flatMap(({ kinds }) => kinds))).toEqual(
      new Set([NEARBY_CHAT, NEARBY_PRESENCE])
    )
    for (const filter of afterStart.historyFilters) {
      expect(filter.since).toBeGreaterThanOrEqual(now - 600)
      expect(filter.since).toBeLessThan(message.created_at)
      expect(filter.limit).toBeGreaterThan(0)
      expect(filter.limit).toBeLessThan(45)
      expect(filter.kinds).toHaveLength(1)
    }

    const secondPage = await profile.context.newPage()
    await openWidget(secondPage, 'activity-second')
    const second = await openNearbyFrame(secondPage)
    await expect(second.getByRole('list', { name: 'Rooms with recent messages' })).toBeVisible()
    expect((await tracker()).created).toBe(afterStart.created)

    await profile.page.getByRole('tab', { name: 'Website', exact: true }).click()
    expect((await tracker()).open).toBe(afterStart.open)

    await second.getByRole('button', { name: 'Browse places', exact: true }).click()
    await expect(second.getByRole('heading', { name: 'Browse places', exact: true })).toBeFocused()
    await expect.poll(async () => (await tracker()).open).toBe(0)
    expect((await tracker()).published).toBe(0)

    await secondPage.getByRole('tab', { name: 'Website', exact: true }).click()
    const reopened = await openNearbyFrame(secondPage)
    const cachedRoom = reopened.getByRole('list', { name: 'Rooms with recent messages' }).getByRole('button').first()
    await expect(cachedRoom).toContainText('São Paulo')
    await expect(reopened.getByRole('status').filter({ hasText: 'Showing recent scan' })).toBeVisible()
    expect((await tracker()).created).toBe(afterStart.created)
    expect((await tracker()).open).toBe(0)

    await profile.worker.evaluate(() => {
      const state = globalThis as typeof globalThis & { activityTracker: { refresh: boolean } }
      state.activityTracker.refresh = true
    })
    const refresh = reopened.getByRole('button', { name: 'Scan again' })
    await refresh.click()
    await expect(cachedRoom).toBeVisible()
    await expect(reopened.getByRole('status').filter({ hasText: 'Updating rooms' })).toBeVisible()
    await expect.poll(async () => (await tracker()).open).toBeGreaterThan(0)
    await expect(cachedRoom).toContainText('2 writers · 2 identities seen')
    await expect(reopened.getByRole('status').filter({ hasText: 'Updating rooms' })).toBeVisible()
    await expect(refresh).toBeEnabled({ timeout: 12_000 })
    await expect(reopened.getByRole('status').filter({ hasText: 'Listening for live activity' })).toBeVisible()
    expect((await tracker()).open).toBeGreaterThan(0)
    await profile.worker.evaluate(() => {
      const state = globalThis as typeof globalThis & { emitLateNearbyMessage: () => void }
      state.emitLateNearbyMessage()
    })
    await expect(cachedRoom).toContainText('3 writers · 3 identities seen')
    expect((await tracker()).published).toBe(0)
    await reopened.getByRole('button', { name: 'Browse places', exact: true }).click()
    await expect.poll(async () => (await tracker()).open).toBe(0)

    const selecting = await openNearbyFrame(profile.page)
    const ranked = selecting
      .getByRole('list', { name: 'Rooms with recent messages' })
      .getByRole('button', { name: /São Paulo.*Metro area/ })
    await expect(ranked).toHaveAccessibleDescription(/Public servers can see the area and your IP/)
    await ranked.press('Enter')
    await expect(selecting.getByRole('heading', { name: 'São Paulo, Brazil' })).toBeFocused()
    await expect(selecting.getByText('Connected', { exact: true })).toBeVisible()
    expect(new Set((await tracker()).joinedRegions)).toEqual(new Set(['6gyf']))
    const sent = 'Remember this metro message'
    await selecting.getByRole('textbox', { name: 'Nearby message' }).fill(sent)
    await selecting.getByRole('button', { name: 'Post', exact: true }).click()
    await expect(selecting.getByText('Accepted by a public server', { exact: true })).toBeVisible()

    await profile.page.getByRole('tab', { name: 'Website', exact: true }).click()
    await expect.poll(async () => (await tracker()).open).toBe(0)
    const returning = await openNearbyFrame(profile.page)
    await returning.getByRole('button', { name: /São Paulo.*Metro area/ }).click()
    await expect(returning.getByText(sent, { exact: true })).toHaveCount(1)
    await expect(returning.getByText('Accepted by a public server', { exact: true })).toBeVisible()
    await returning.getByText('Room settings', { exact: true }).click()
    await returning.getByText('Wide region', { exact: true }).click()
    await expect(returning.locator('header').getByText('Wide region', { exact: true })).toBeVisible()
    await expect(returning.getByText('Connected', { exact: true })).toBeVisible()
    await expect(returning.getByText(sent, { exact: true })).toHaveCount(0)
    expect(new Set((await tracker()).joinedRegions)).toEqual(new Set(['6g', '6gyf']))
    await returning.getByRole('button', { name: 'Leave' }).click()
    await expect.poll(async () => (await tracker()).open).toBe(0)
  } finally {
    await profile.close()
  }
})

test('Near me completes in the extension permission window on a site blocking frame geolocation', async () => {
  const profile = await openProfile('nearby-location-window')
  try {
    await profile.worker.evaluate(() => {
      Object.assign(globalThis, {
        WebSocket: class extends EventTarget {
          readyState = 3
          close() {}
        }
      })
    })
    await profile.context.route('https://nearby-location-policy.ghostchat-test.example/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        headers: { 'Permissions-Policy': 'geolocation=()' },
        body: '<!doctype html><title>Restricted geolocation</title>'
      })
    )
    await openWidget(profile.page, 'nearby-location-policy')
    const nearby = await openNearbyFrame(profile.page)
    const allowedInFrame = await nearby.evaluate(() =>
      (
        document as Document & { featurePolicy?: { allowsFeature: (feature: string) => boolean } }
      ).featurePolicy?.allowsFeature('geolocation')
    )
    expect(allowedInFrame).toBe(false)
    const popupPromise = profile.context.waitForEvent('page')
    await nearby.getByRole('button', { name: 'Near me', exact: true }).click()
    const popup = await popupPromise
    await popup.waitForURL(/nearby-location\.html#/)
    await expect(popup.getByRole('heading', { name: 'Find chats near you' })).toBeVisible()
    await popup.evaluate(() => {
      const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
      chrome.permissions.request = async () => true
      navigator.geolocation.getCurrentPosition = (success) => {
        success({ coords: { latitude: 39.9334, longitude: 32.8597 }, timestamp: Date.now() } as GeolocationPosition)
      }
    })
    await popup
      .getByRole('button', { name: 'Allow location' })
      .click()
      .catch((error) => {
        if (!popup.isClosed()) throw error
      })
    await expect(nearby.getByRole('heading', { name: 'Near you', exact: true })).toBeVisible()
    await expect.poll(() => popup.isClosed()).toBe(true)
    await expect(nearby.getByRole('button', { name: 'Near me', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await nearby.getByRole('button', { name: 'Open your local room' }).click()
    await expect(nearby.getByRole('heading', { name: 'Around your location' })).toBeVisible()
    await expect(nearby.locator('header').getByText('Metro area', { exact: true })).toBeVisible()
    await expect(nearby.getByRole('log', { name: 'Nearby messages' })).toBeVisible()
  } finally {
    await profile.close()
  }
})

test('Active rooms receives genuine public activity in the packaged browser', async () => {
  test.skip(process.env.GHOSTCHAT_NEARBY_ACTIVITY_LIVE !== '1', 'Requires live public relay access')
  test.setTimeout(110_000)
  const profile = await openProfile('nearby-activity-live')
  try {
    await profile.page.setViewportSize({ width: 390, height: 730 })
    await openWidget(profile.page, 'activity-live')
    const frame = await openNearbyFrame(profile.page)
    const rooms = frame.getByRole('list', { name: /Rooms with recent (messages|check-ins)/ }).getByRole('button')
    await expect(rooms.first()).toBeVisible({ timeout: 75_000 })
    await expect(
      frame.getByRole('status', { name: '', exact: true }).filter({ hasText: /Checked \d+ relays?/ })
    ).toBeVisible({ timeout: 95_000 })
    console.log(
      'NEARBY_ACTIVITY',
      JSON.stringify({
        coverage: await frame.getByText(/Checked \d+ relays?/).textContent(),
        conversations: await frame
          .getByRole('list', { name: 'Rooms with recent messages' })
          .getByRole('button')
          .allTextContents(),
        checkIns: await frame
          .getByRole('list', { name: 'Rooms with recent check-ins' })
          .getByRole('button')
          .allTextContents()
      })
    )
    const evidence = process.env.GHOSTCHAT_NEARBY_EVIDENCE
    if (evidence) {
      await mkdir(evidence, { recursive: true })
      await profile.page
        .getByRole('region', { name: 'GhostChat panel' })
        .screenshot({ path: join(evidence, 'active-rooms-390.png') })
    }
  } finally {
    await profile.close()
  }
})

test('exact Nearby candidate exchanges public messages on real relays', async () => {
  test.skip(process.env.GHOSTCHAT_NEARBY_LIVE !== '1', 'Requires public relay publication')
  test.setTimeout(75_000)
  const first = await openProfile('nearby-first')
  const second = await openProfile('nearby-second')
  async function joinNearby(page: Page, hostname: string) {
    await openWidget(page, hostname)
    const frame = await openNearbyFrame(page)
    await chooseNearbyPlace(frame, 'Longyearbyen, Norway')
    await expect(frame.getByText('Connected', { exact: true })).toBeVisible({ timeout: 20_000 })
    return frame
  }
  try {
    const [pageA, pageB] = await Promise.all([joinNearby(first.page, 'nearby-a'), joinNearby(second.page, 'nearby-b')])
    for (const [sender, recipient] of [
      [pageA, pageB],
      [pageB, pageA]
    ] as const) {
      const nonce = 'Synthetic GhostChat Nearby interoperability check ' + crypto.randomUUID().slice(0, 12)
      await sender.getByRole('textbox', { name: 'Nearby message' }).fill(nonce)
      await sender.getByRole('button', { name: 'Post' }).click()
      await expect(
        recipient.getByRole('log', { name: 'Nearby messages' }).getByText(nonce, { exact: true })
      ).toHaveCount(1, { timeout: 20_000 })
      const message = sender.getByText(nonce, { exact: true }).locator('xpath=ancestor::*[@data-message-id]/..')
      await expect(message.getByText('Accepted by a public server', { exact: true })).toBeVisible()
    }
    const evidence = process.env.GHOSTCHAT_NEARBY_EVIDENCE
    if (evidence) {
      await mkdir(evidence, { recursive: true })
      await second.page
        .getByRole('region', { name: 'GhostChat panel' })
        .screenshot({ path: join(evidence, 'nearby-live.png') })
    }
    await pageB.getByRole('button', { name: 'Actions for message from Guest' }).click()
    await pageB.getByRole('menuitem', { name: 'Block identity' }).click()
    await expect(pageB.getByText('Guest blocked', { exact: false })).toBeVisible()
    await pageB.getByRole('button', { name: 'Undo' }).click()
    await expect(pageB.getByText('Guest blocked', { exact: false })).toHaveCount(0)
    await pageB.getByRole('button', { name: 'Leave' }).click()
    await expect(pageB.getByRole('log', { name: 'Nearby messages' })).toHaveCount(0)
    await expect(pageB.getByRole('heading', { name: 'Active rooms' })).toBeFocused()
  } finally {
    await Promise.allSettled([first.close(), second.close()])
  }
})

test('launcher and panel geometry survive pointer, keyboard and viewport changes', async () => {
  const profile = await openProfile('geometry-reader', { reduceMotion: true, hasTouch: true })
  const { page, context } = profile
  try {
    await page.setViewportSize({ width: 1000, height: 1050 })
    await openWidget(page, 'widget-geometry')
    const launcher = page.getByRole('button', { name: 'Close GhostChat' })
    const panel = page.getByRole('region', { name: 'GhostChat panel' })
    const widthHandle = panel.getByRole('button', { name: 'Resize GhostChat width' })
    const heightHandle = panel.getByRole('button', { name: 'Resize GhostChat height' })
    const box = async () => (await panel.boundingBox())!

    await expect(widthHandle).toHaveAttribute('data-edge', 'left')
    await expect(heightHandle).toHaveAttribute('data-edge', 'top')
    expect(await widthHandle.evaluate((el) => getComputedStyle(el, '::after').width)).toBe('2px')
    expect(await heightHandle.evaluate((el) => getComputedStyle(el, '::after').height)).toBe('2px')

    const firstPanel = await box()
    await widthHandle.press('ArrowLeft')
    await expect.poll(async () => (await box()).width).toBeCloseTo(firstPanel.width + 16, 0)
    const side = (await widthHandle.boundingBox())!
    await page.mouse.move(side.x + side.width / 2, side.y + side.height / 2)
    await page.mouse.down()
    await page.mouse.move(side.x + side.width / 2 - 40, side.y + side.height / 2, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => (await box()).width).toBeCloseTo(firstPanel.width + 56, 0)
    const savedWidth = (await box()).width
    await heightHandle.press('ArrowUp')
    await expect.poll(async () => (await box()).height).toBeCloseTo(firstPanel.height + 16, 0)
    await heightHandle.press('ArrowDown')
    await expect.poll(async () => (await box()).height).toBeCloseTo(firstPanel.height, 0)

    const top = (await heightHandle.boundingBox())!
    await page.mouse.move(top.x + top.width / 2, top.y + top.height / 2)
    await page.mouse.down()
    await page.mouse.move(top.x + top.width / 2, top.y + top.height / 2 + 90, { steps: 6 })
    await page.mouse.up()
    await expect.poll(async () => (await box()).height).toBeCloseTo(firstPanel.height - 90, 0)
    const shortened = await box()
    expect(shortened.y + shortened.height).toBeCloseTo(firstPanel.y + firstPanel.height, 0)
    expect(shortened.width).toBeCloseTo(savedWidth, 0)

    const touchHandle = (await heightHandle.boundingBox())!
    expect(touchHandle.height).toBeGreaterThanOrEqual(24)
    const tx = Math.round(touchHandle.x + touchHandle.width / 2)
    const ty = Math.round(touchHandle.y + touchHandle.height / 2)
    const cdp = await context.newCDPSession(page)
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tx, y: ty }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: tx, y: ty - 36 }] })
      await expect.poll(async () => (await box()).height).toBeCloseTo(shortened.height + 36, 0)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
      await expect.poll(async () => (await box()).height).toBeCloseTo(shortened.height, 0)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tx, y: ty }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: tx, y: ty - 54 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } finally {
      await cdp.detach()
    }
    await expect.poll(async () => (await box()).height).toBeCloseTo(shortened.height + 54, 0)
    const savedHeight = (await box()).height
    const evidence = process.env.GHOSTCHAT_RESIZE_EVIDENCE
    if (evidence) {
      await mkdir(evidence, { recursive: true })
      await heightHandle.blur()
      await page.mouse.move(4, 4)
      await panel.screenshot({ path: join(evidence, 'widget-resize-edges.png') })
    }

    const firstLauncher = (await launcher.boundingBox())!
    await page.mouse.move(firstLauncher.x + 22, firstLauncher.y + 22)
    await page.mouse.down()
    await page.mouse.move(firstLauncher.x - 116, firstLauncher.y - 47, { steps: 8 })
    await page.mouse.up()
    await expect(launcher).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(async () => (await launcher.boundingBox())!.x).toBeLessThan(firstLauncher.x - 100)
    const savedX = (await launcher.boundingBox())!.x

    await page.setViewportSize({ width: 320, height: 590 })
    await expect
      .poll(async () => {
        const narrow = await box()
        return narrow.x >= 0 && narrow.x + narrow.width <= 320 && narrow.y >= 0 && narrow.y + narrow.height <= 590
      })
      .toBe(true)
    await expect(heightHandle).toBeVisible()
    await expect(widthHandle).toHaveCount(0)
    expect((await box()).height).toBeLessThan(savedHeight)

    await page.setViewportSize({ width: 1000, height: 1050 })
    await expect.poll(async () => (await launcher.boundingBox())!.x).toBeCloseTo(savedX, 0)
    await page.reload()
    await expect(panel).toBeVisible()
    await expect.poll(async () => (await box()).width).toBeCloseTo(savedWidth, 0)
    await expect.poll(async () => (await box()).height).toBeCloseTo(savedHeight, 0)
    await expect.poll(async () => (await launcher.boundingBox())!.x).toBeCloseTo(savedX, 0)

    const relocatedLauncher = (await launcher.boundingBox())!
    await page.mouse.move(relocatedLauncher.x + 22, relocatedLauncher.y + 22)
    await page.mouse.down()
    await page.mouse.move(relocatedLauncher.x + 22, 110, { steps: 9 })
    await page.mouse.up()
    await expect(heightHandle).toHaveAttribute('data-edge', 'bottom')
    const below = await box()
    await heightHandle.press('ArrowDown')
    await expect.poll(async () => (await box()).height).toBeCloseTo(below.height + 16, 0)
    expect((await box()).y).toBeCloseTo(below.y, 0)
  } finally {
    await profile.close()
  }
})

test('original round launcher preserves animation and its menu inherits widget typography', async () => {
  const profile = await openProfile('launcher-motion', { hasTouch: true })
  const page = profile.page
  try {
    await page.setViewportSize({ width: 320, height: 590 })
    await page.goto('https://launcher-motion.ghostchat-test.example/')
    const launcher = page.locator('[data-ghostchat-launcher]')
    const video = launcher.locator('video')
    await expect(launcher).toHaveAttribute('data-animated', 'true')
    await expect(video).toHaveAttribute('src', /\/ghostchat_transparent\.webm$/)
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0)
    const ring = () => launcher.evaluate((element) => getComputedStyle(element, '::after').animationName)
    await expect.poll(ring).toBe('gc-launcher-spin')
    expect(
      await launcher.evaluate((element) => Number.parseFloat(getComputedStyle(element).borderTopLeftRadius))
    ).toBeGreaterThanOrEqual(28)

    await page.evaluate(() => {
      document.body.style.fontFamily = 'Times New Roman'
    })
    await launcher.press('Shift+F10')
    const menu = page.getByRole('group', { name: 'GhostChat launcher options' })
    const menuItem = menu.getByRole('button', { name: 'Use light theme' })
    await expect(menuItem).toBeVisible()
    await expect(menu.getByRole('button', { name: /(?:Pause|Resume) animation/ })).toHaveCount(0)
    expect(await menuItem.evaluate((element) => getComputedStyle(element).fontFamily)).toMatch(/sans-serif/)
    await menuItem.press('Escape')
    await launcher.click()
    await page.getByRole('button', { name: 'Site signals' }).click()
    const signals = page.getByRole('heading', { name: 'Site signals for this page' })
    expect(await signals.evaluate((element) => getComputedStyle(element).fontFamily)).toMatch(/sans-serif/)
    await page.keyboard.press('Escape')
    await launcher.click()

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true)
    await expect.poll(ring).toBe('none')

    const start = (await launcher.boundingBox())!
    const x = Math.round(start.x + start.width / 2)
    const y = Math.round(start.y + start.height / 2)
    const cdp = await profile.context.newCDPSession(page)
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 90, y: y - 60 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } finally {
      await cdp.detach()
    }
    await expect.poll(async () => (await launcher.boundingBox())!.x).toBeCloseTo(start.x - 90, 0)
    await expect(launcher).toHaveAttribute('aria-expanded', 'false')
    await page.reload()
    await expect.poll(async () => (await launcher.boundingBox())?.x).toBeCloseTo(start.x - 90, 0)
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true)
    await launcher.tap()
    await expect(launcher).toHaveAttribute('aria-expanded', 'true')
    await expect(video).toBeVisible()
    const button = (await launcher.boundingBox())!
    const panel = (await page.getByRole('region', { name: 'GhostChat panel' }).boundingBox())!
    expect(panel.y + panel.height).toBeLessThan(button.y)
  } finally {
    await profile.close()
  }
})
