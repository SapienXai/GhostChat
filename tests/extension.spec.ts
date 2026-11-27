import { test, expect, chromium } from '@playwright/test'
import type { Browser } from 'wxt/browser'
import type { BrowserContext, Page } from '@playwright/test'
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { startSignaling } from './signaling-fixture'

const extension = resolve(process.env.GHOSTCHAT_EXTENSION_DIR ?? '.output/e2e/chrome-mv3')
const port = Number(process.env.GHOSTCHAT_TEST_PORT ?? 39421)
const baseline = process.env.GHOSTCHAT_MEASURE === 'baseline'
const benchmark = process.env.GHOSTCHAT_MEASURE === 'benchmark'

async function openProfile(name: string, settings: { directory?: string; package?: string; seed?: boolean } = {}) {
  const profile = settings.directory ?? (await mkdtemp(join(tmpdir(), 'ghostchat-e2e-')))
  const packagePath = settings.package ?? extension
  let context: BrowserContext | undefined
  const native = process.env.GHOSTCHAT_NATIVE_BROWSER
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: native === 'chrome' ? 'chrome' : 'chromium',
      ignoreDefaultArgs: native ? ['--disable-extensions'] : undefined,
      executablePath: process.env.GHOSTCHAT_CHROMIUM_PATH,
      headless: true,
      viewport: { width: 1120, height: 800 },
      args: [
        ...(native
          ? ['--enable-unsafe-extension-debugging']
          : [`--disable-extensions-except=${packagePath}`, `--load-extension=${packagePath}`]),
        ...(baseline || benchmark || process.env.GHOSTCHAT_MEASURE === 'live'
          ? []
          : ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'])
      ]
    })
    if (native) {
      const browser = context.browser()
      if (!browser) throw new Error('Native browser debugging session unavailable')
      const cdp = await browser.newBrowserCDPSession()
      await cdp.send('Extensions.loadUnpacked', { path: packagePath })
      console.log(`Native binary: ${browser.version()}`)
    }
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
    const extensionUrl = new URL(worker.url()).origin
    // URL.origin is opaque for the chrome-extension scheme in Node.
    const options = context.pages()[0] ?? (await context.newPage())
    await options.goto(internalOptions(worker.url(), extensionUrl))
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

async function openWidget(page: Page, hostname: string) {
  const started = performance.now()
  await page.goto(`https://${hostname}.ghostchat-test.example/private?session=fixture-secret#private-fragment`)
  const launcher = page.locator('ghost-chat button:has(video)')
  await launcher.waitFor()
  if (!(await page.locator('ghost-chat textarea').isVisible())) await launcher.click()
  await expect(page.locator('ghost-chat textarea')).toBeVisible()
  return performance.now() - started
}

async function sendText(page: Page, message: string) {
  const composer = page.locator('ghost-chat textarea')
  await composer.fill(message)
  await composer.press('Enter')
}

type StoredMessage = { body: string; fromInfo?: { origin?: string } }

async function historyRecords(options: Page, hostname: string, key: string) {
  return await options.evaluate(
    async ({ hostname, key }) => {
      return await new Promise<StoredMessage[]>((resolve) => {
        const open = indexedDB.open('ghostchat')
        open.onupgradeneeded = () => open.transaction?.abort()
        open.onerror = () => resolve([])
        open.onsuccess = () => {
          const db = open.result
          if (!db.objectStoreNames.contains('history-v1')) {
            db.close()
            resolve([])
            return
          }
          const request = db
            .transaction('history-v1')
            .objectStore('history-v1')
            .get(`https://${hostname}.ghostchat-test.example:${key}`)
          request.onsuccess = () => {
            resolve(request.result?.entries ?? [])
            db.close()
          }
          request.onerror = () => {
            db.close()
            resolve([])
          }
        }
      })
    },
    { hostname, key }
  )
}

async function messagesInStorage(options: Page, hostname: string, key: string) {
  return (await historyRecords(options, hostname, key)).map(({ body }) => body)
}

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
      await expect(user.page.getByText('Site signals', { exact: true })).toBeVisible()
      if (!benchmark) {
        for (const scope of ['Local', 'Global']) {
          if (scope === 'Global') await user.page.getByRole('switch', { name: /local and global/i }).click()
          await user.page.getByRole('button', { name: /ONLINE/ }).focus()
          await expect(user.page.getByText('Simulated bots', { exact: true })).toBeVisible()
          await expect(user.page.getByText('Simulated AI', { exact: true })).toBeVisible()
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
    await expect(a.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
    await expect(b.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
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
    await expect(a.page.getByText('Received by a peer').last()).toBeVisible()
    expect((await messagesInStorage(b.options, 'room-a', globalKey)).some((body) => body === 'alice-49')).toBe(false)

    await b.page.reload()
    await expect(b.page.getByText('alice-49', { exact: true })).toBeVisible({ timeout: 15_000 })
    await openWidget(b.page, 'room-b')
    await sendText(b.page, 'only-in-room-b')
    await expect.poll(async () => await messagesInStorage(b.options, 'room-b', localKey)).toContain('only-in-room-b')
    expect(await messagesInStorage(a.options, 'room-a', localKey)).not.toContain('only-in-room-b')

    for (const page of [a.page, b.page]) {
      await page.getByRole('switch', { name: /local and global/i }).click()
    }
    await Promise.all(
      [a.page, b.page].map((page) =>
        expect(page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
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
          expect(page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
        )
      )
      await sendText(b.page, `reconnected-${retry}`)
      await expect
        .poll(async () => await messagesInStorage(a.options, 'room-a', globalKey), { timeout: 15_000 })
        .toContain(`reconnected-${retry}`)
    }
    await a.options.evaluate(async () => {
      const ext = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
      const { GHOST_CHAT_USER_INFO: profile } = await ext.storage.sync.get('GHOST_CHAT_USER_INFO')
      await ext.storage.sync.set({ GHOST_CHAT_USER_INFO: { ...profile, shareDomainActivity: true } })
    })
    await a.page.reload()
    await openWidget(a.page, 'room-a')
    await expect(a.page.getByRole('switch', { name: /local and global/i })).toHaveAttribute('aria-checked', 'false')
    await expect(b.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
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
  test.setTimeout(45_000)
  const a = await openProfile('ghostchat-rc-a')
  const b = await openProfile('ghostchat-rc-b')
  const room = 'live-' + crypto.randomUUID().slice(0, 12)
  try {
    await Promise.all([openWidget(a.page, room), openWidget(b.page, room)])
    await expect(a.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
    await sendText(a.page, 'GhostChat candidate live verification')
    await expect(b.page.getByText('GhostChat candidate live verification', { exact: true })).toBeVisible()
    await expect(a.page.getByText('Received by a peer').last()).toBeVisible()
  } finally {
    await Promise.all([a.close(), b.close()])
  }
})

test('bounded relay-only WebRTC with isolated TURN', async () => {
  test.skip(!process.env.GHOSTCHAT_TURN_FILE, 'A local TURN credential file is required')
  const signaling = await startSignaling(port)
  const a = await openProfile('relay-a')
  const b = await openProfile('relay-b')
  try {
    await Promise.all([openWidget(a.page, 'relay'), openWidget(b.page, 'relay')])
    await expect(a.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
    await sendText(a.page, 'controlled TURN message')
    await expect(b.page.getByText('controlled TURN message', { exact: true })).toBeVisible()
    await expect(a.page.getByText('Received by a peer').last()).toBeVisible()
    expect([...signaling.candidateTypes]).toEqual(['relay'])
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
  const a = await openProfile('soak-a')
  const b = await openProfile('soak-b')
  const evidence = process.env.GHOSTCHAT_SOAK_LOG ?? '.output/certification/soak.jsonl'
  const problems: string[] = []
  for (const { page } of [a, b]) {
    page.on('pageerror', (error) => problems.push(error.message))
  }
  try {
    await Promise.all([openWidget(a.page, 'soak'), openWidget(b.page, 'soak')])
    const session = await a.context.newCDPSession(a.page)
    await session.send('Performance.enable')
    const start = Date.now()
    let iteration = 0
    let useGlobal = false
    while (Date.now() - start < minutes * 60_000) {
      if (iteration && iteration % 3 === 0) {
        for (const { page } of [a, b]) await page.getByRole('switch', { name: /local and global/i }).click()
        useGlobal = !useGlobal
      }
      if (iteration && iteration % 5 === 0) {
        for (const socket of signaling.io.of('/').sockets.values()) socket.conn.close()
        await expect.poll(() => signaling.io.of('/').sockets.size, { timeout: 15_000 }).toBe(2)
        const spare = await a.context.newPage()
        await spare.goto('https://soak-spare.ghostchat-test.example/')
        await expect(spare.getByRole('button', { name: 'Open GhostChat' })).toBeVisible()
        await spare.close()
      }
      await Promise.all(
        [a.page, b.page].map((page) =>
          expect(page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
        )
      )
      const body = `soak-${iteration}-${useGlobal ? 'global' : 'local'}`
      await sendText(a.page, body)
      await expect(b.page.getByText(body, { exact: true })).toHaveCount(1)
      await expect(a.page.getByText('Received by a peer').last()).toBeVisible()
      const { metrics } = await session.send('Performance.getMetrics')
      await appendFile(
        evidence,
        JSON.stringify({
          elapsedMs: Date.now() - start,
          iteration,
          scope: useGlobal ? 'global' : 'local',
          sockets: signaling.io.of('/').sockets.size,
          heap: metrics.find(({ name }) => name === 'JSHeapUsedSize')?.value,
          taskSeconds: metrics.find(({ name }) => name === 'TaskDuration')?.value,
          pageErrors: problems.length
        }) + '\n'
      )
      iteration++
      const remaining = minutes * 60_000 - (Date.now() - start)
      if (remaining > 0) await new Promise((sleep) => setTimeout(sleep, Math.min(remaining, 30_000)))
    }
    await appendFile(
      evidence,
      JSON.stringify({ completedMs: Date.now() - start, iteration, pageErrors: problems }) + '\n'
    )
    expect(problems).toEqual([])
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
  const root = await mkdtemp(join(tmpdir(), 'ghostchat-upgrade-'))
  const aPackage = join(root, 'a-package')
  const bPackage = join(root, 'b-package')
  const aData = join(root, 'a-data')
  const bData = join(root, 'b-data')
  const install = async (zip: string, directory: string) => {
    await rm(directory, { force: true, recursive: true })
    await mkdir(directory)
    execFileSync('unzip', ['-q', resolve(zip), '-d', directory])
  }
  const username = 'upgrade-owner'
  const token = crypto.randomUUID().slice(0, 8)
  const sites = [`upgrade-${token}`, `other-${token}`]
  const key = 'GHOST_CHAT_MESSAGE_LIST'
  let a: Awaited<ReturnType<typeof openProfile>> | undefined
  let b: Awaited<ReturnType<typeof openProfile>> | undefined
  try {
    await Promise.all([install(oldZip!, aPackage), install(oldZip!, bPackage)])
    a = await openProfile(username, { directory: aData, package: aPackage })
    b = await openProfile('upgrade-friend', { directory: bData, package: bPackage })
    const stableId = a.extensionId
    for (const [index, site] of sites.entries()) {
      await Promise.all([openWidget(a.page, site), openWidget(b.page, site)])
      await expect(a.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
      await sendText(b.page, `legacy exchange ${index}`)
      await expect(a.page.getByText(`legacy exchange ${index}`, { exact: true })).toBeVisible()
      await expect
        .poll(async () => JSON.stringify((await legacyHistory(a!.page)).values))
        .toContain(`legacy exchange ${index}`)
    }
    await a.close()
    a = undefined
    await install(newZip!, aPackage)
    a = await openProfile(username, { directory: aData, package: aPackage, seed: false })
    expect(a.extensionId).toBe(stableId)
    expect(
      await a.options.evaluate(async () => {
        const ext = (globalThis as typeof globalThis & { chrome: typeof Browser }).chrome
        const { GHOST_CHAT_USER_INFO: profile } = await ext.storage.sync.get('GHOST_CHAT_USER_INFO')
        return { version: ext.runtime.getManifest().version, name: profile?.name }
      })
    ).toEqual({ version: '0.7.0', name: username })
    for (const [index, site] of sites.entries()) {
      await openWidget(a.page, site)
      expect(JSON.stringify((await legacyHistory(a.page)).values)).toContain(`legacy exchange ${index}`)
      await expect(a.page.getByText(`legacy exchange ${index}`, { exact: true })).toHaveCount(1)
      await expect.poll(() => messagesInStorage(a!.options, site, key)).toContain(`legacy exchange ${index}`)
      expect(
        await a.page.evaluate(async (key) => {
          return await new Promise<boolean>((resolve, reject) => {
            const open = indexedDB.open('keyval-store', 1)
            open.onsuccess = () => {
              const db = open.result
              const keys = db.transaction('keyval').objectStore('keyval').getAllKeys()
              keys.onsuccess = () => {
                resolve(keys.result.some((item) => String(item).includes(key)))
                db.close()
              }
              keys.onerror = () => reject(keys.error)
            }
            open.onerror = () => reject(open.error)
          })
        }, 'GHOST_CHAT_0.6.4')
      ).toBe(true)
    }
    await b.close()
    b = undefined
    await install(newZip!, bPackage)
    b = await openProfile('upgrade-friend', { directory: bData, package: bPackage, seed: false })
    await openWidget(b.page, sites[1])
    await expect(a.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
    await sendText(a.page, 'both profiles upgraded')
    await expect(b.page.getByText('both profiles upgraded', { exact: true })).toBeVisible()
    await expect(a.page.getByText('Received by a peer').last()).toBeVisible()
    await expect.poll(() => messagesInStorage(a!.options, sites[1], key)).toContain('both profiles upgraded')
    await a.close()
    a = undefined
    a = await openProfile(username, { directory: aData, package: aPackage, seed: false })
    expect(a.extensionId).toBe(stableId)
    await openWidget(a.page, sites[1])
    await expect(a.page.getByText('both profiles upgraded', { exact: true })).toHaveCount(1)
    console.log(
      `Same extension ID ${stableId}, actual legacy traffic, two origin migrations and browser restart passed`
    )
  } finally {
    await Promise.all([a?.close(), b?.close()])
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
  try {
    execFileSync('unzip', ['-q', resolve(oldZip!), '-d', oldPath])
    execFileSync('unzip', ['-q', resolve(newZip!), '-d', newPath])
    oldProfile = await openProfile('legacy-version', { package: oldPath })
    newProfile = await openProfile('candidate-version', { package: newPath })
    const site = `mixed-${crypto.randomUUID().slice(0, 8)}`
    await Promise.all([openWidget(oldProfile.page, site), openWidget(newProfile.page, site)])
    await expect(newProfile.page.getByText('P2P Waiting Peer', { exact: true })).toBeVisible({ timeout: 25_000 })
    await sendText(newProfile.page, 'v2 isolated message')
    await expect(newProfile.page.getByText('Local only').last()).toBeVisible()
    await sendText(oldProfile.page, 'legacy isolated message')
    await expect(oldProfile.page.getByText('legacy isolated message', { exact: true })).toHaveCount(1)
    await expect(oldProfile.page.getByText('v2 isolated message', { exact: true })).toHaveCount(0)
    await expect(newProfile.page.getByText('legacy isolated message', { exact: true })).toHaveCount(0)
  } finally {
    await Promise.all([oldProfile?.close(), newProfile?.close()])
    await rm(root, { recursive: true, force: true })
  }
})

test('real WebRTC reachability with independent participant profiles', async () => {
  const levels = (process.env.GHOSTCHAT_PEER_LEVELS ?? '')
    .split(',')
    .map(Number)
    .filter((n) => n >= 2 && n <= 20)
  test.skip(!levels.length, 'Set GHOSTCHAT_PEER_LEVELS for a controlled browser load run')
  test.setTimeout(240_000)
  const signaling = await startSignaling(port)
  try {
    for (const count of levels) {
      const profiles: Awaited<ReturnType<typeof openProfile>>[] = []
      try {
        for (let index = 0; index < count; index++) profiles.push(await openProfile(`load-${index}`))
        const started = Date.now()
        await Promise.all(profiles.map(({ page }) => openWidget(page, `participants-${count}`)))
        const readiness = await Promise.allSettled(
          profiles.map(({ page }) =>
            expect(page.getByRole('button', { name: new RegExp(`^ONLINE\\s*${count}$`, 'i') })).toBeVisible({
              timeout: 25_000
            })
          )
        )
        const readyMs = Date.now() - started
        const body = `scale broadcast ${count}`
        const beginMessage = Date.now()
        await sendText(profiles[0].page, body)
        const receivers = profiles.slice(1)
        const delivery = await Promise.allSettled(
          receivers.map(({ page }) => expect(page.getByText(body, { exact: true })).toHaveCount(1))
        )
        const reached = delivery.filter((result) => result.status === 'fulfilled').length
        const allPeersReady = readiness.every((result) => result.status === 'fulfilled')
        const online = await Promise.all(
          profiles.map(({ page }) => page.getByRole('button', { name: /^ONLINE/i }).innerText())
        )
        const ack = profiles[0].page.getByText('Received by a peer').last()
        const acknowledged = ack.waitFor({ state: 'visible' }).then(
          () => true,
          () => false
        )
        console.log(
          JSON.stringify({
            participants: count,
            reached,
            allPeersReady,
            online,
            readyMs,
            broadcastMs: Date.now() - beginMessage,
            signalingSockets: signaling.io.of('/').sockets.size,
            acknowledged: await acknowledged
          })
        )
        expect.soft(allPeersReady, `Full mesh with ${count} profiles`).toBe(true)
        expect.soft(reached, `Unique recipients with ${count} profiles`).toBe(count - 1)
        expect.soft(await acknowledged, `Sender ACK with ${count} profiles`).toBe(true)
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
  const user = await openProfile('tabs')
  const pages: Page[] = []
  try {
    const cdp = await user.context.newCDPSession(user.page)
    await cdp.send('Performance.enable')
    const sample = async () => {
      const before = await cdp.send('Performance.getMetrics')
      await new Promise((sleep) => setTimeout(sleep, 1500))
      const after = await cdp.send('Performance.getMetrics')
      const metric = (data: typeof after, name: string) => data.metrics.find((item) => item.name === name)?.value ?? 0
      return {
        heap: metric(after, 'JSHeapUsedSize'),
        taskMsOver1500: Math.round((metric(after, 'TaskDuration') - metric(before, 'TaskDuration')) * 1000)
      }
    }
    for (const count of levels) {
      while (pages.length < count) {
        const page = pages.length ? await user.context.newPage() : user.page
        await page.goto(`https://tabs-${pages.length % 3}.ghostchat-test.example/`)
        await expect(page.locator('ghost-chat button:has(video)')).toBeVisible()
        pages.push(page)
      }
      await expect.poll(() => signaling.io.of('/').sockets.size).toBe(count)
      const closed = await sample()
      const originTabs = pages.slice(0, 3)
      for (const page of originTabs) await page.locator('ghost-chat button:has(video)').click()
      await Promise.all(pages.map((page) => expect(page.locator('ghost-chat textarea')).toBeVisible()))
      await expect(user.page.getByRole('button', { name: /^ONLINE\s*1$/i })).toBeVisible()
      const open = await sample()
      console.log(JSON.stringify({ tabs: count, signalingSockets: signaling.io.of('/').sockets.size, closed, open }))
      for (const page of originTabs) await page.locator('ghost-chat button:has(video)').click()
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
    await expect(b.page.getByRole('button', { name: /^ONLINE\s*2$/i })).toBeVisible({ timeout: 25_000 })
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

test('browser freeze and service worker restart preserve recovery and history', async () => {
  test.skip(process.env.GHOSTCHAT_LIFECYCLE !== '1', 'Explicit Chromium lifecycle test')
  test.setTimeout(90_000)
  const signaling = await startSignaling(port)
  const a = await openProfile('lifecycle-a')
  const b = await openProfile('lifecycle-b')
  try {
    await Promise.all([openWidget(a.page, 'lifecycle'), openWidget(b.page, 'lifecycle')])
    await expect(a.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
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
    await expect(a.page.getByText('P2P Ready', { exact: true })).toBeVisible({ timeout: 25_000 })
    await sendText(a.page, 'after Chromium resume')
    await expect(b.page.getByText('after Chromium resume', { exact: true })).toHaveCount(1)
    await expect(a.page.getByText('Received by a peer').last()).toBeVisible()
    await cdp.send('ServiceWorker.enable')
    await cdp.send('ServiceWorker.stopAllWorkers')
    await openWidget(a.page, 'lifecycle')
    await expect(a.page.getByText('before Chromium freeze', { exact: true })).toHaveCount(1)
    await expect(a.page.getByText('after Chromium resume', { exact: true })).toHaveCount(1)
    console.log('Controlled CDP freeze, WebSocket interruption, resume, service-worker stop and history reload passed.')
  } finally {
    await Promise.all([a.close(), b.close()])
    await signaling.close()
  }
})
