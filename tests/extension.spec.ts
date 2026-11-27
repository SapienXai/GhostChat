import { test, expect, chromium } from '@playwright/test'
import type { Browser } from 'wxt/browser'
import type { BrowserContext, Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { startSignaling } from './signaling-fixture'

const extension = resolve(process.env.GHOSTCHAT_EXTENSION_DIR ?? '.output/e2e/chrome-mv3')
const port = 39421
const baseline = process.env.GHOSTCHAT_MEASURE === 'baseline'
const benchmark = process.env.GHOSTCHAT_MEASURE === 'benchmark'

async function openProfile(name: string) {
  const profile = await mkdtemp(join(tmpdir(), 'ghostchat-e2e-'))
  let context: BrowserContext | undefined
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      executablePath: process.env.GHOSTCHAT_CHROMIUM_PATH,
      headless: true,
      viewport: { width: 1120, height: 800 },
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        ...(baseline || benchmark || process.env.GHOSTCHAT_MEASURE === 'live'
          ? []
          : ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'])
      ]
    })
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
    const extensionUrl = new URL(worker.url()).origin
    // URL.origin is opaque for the chrome-extension scheme in Node.
    const options = context.pages()[0] ?? (await context.newPage())
    await options.goto(internalOptions(worker.url(), extensionUrl))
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
    await context.route('https://*.ghostchat-test.example/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>Private document label</title><meta name="description" content="Private metadata"><body>GhostChat test page</body>'
      })
    )
    const page = await context.newPage()
    if (process.env.GHOSTCHAT_TEST_DEBUG) {
      page.on('console', (msg) => {
        if (msg.type() === 'error') console.log(name, msg.text())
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
      close: async () => {
        await context?.close()
        await rm(profile, { force: true, recursive: true })
      }
    }
  } catch (error) {
    await context?.close()
    await rm(profile, { force: true, recursive: true })
    throw error
  }
}

function internalOptions(workerUrl: string, origin: string) {
  return origin === 'null' ? new URL('/options.html', workerUrl).href : `${origin}/options.html`
}

async function openWidget(page: Page, hostname: string) {
  const started = performance.now()
  await page.goto(`https://${hostname}.ghostchat-test.example/private?session=fixture-secret#private-fragment`)
  if (!(await page.locator('ghost-chat textarea').isVisible()))
    await page.locator('ghost-chat button:has(video)').click()
  await expect(page.locator('ghost-chat textarea')).toBeVisible()
  return performance.now() - started
}

async function sendText(page: Page, message: string) {
  const composer = page.locator('ghost-chat textarea')
  await composer.fill(message)
  await composer.press('Enter')
}

async function messagesInStorage(options: Page, hostname: string, key: string) {
  return await options.evaluate(
    async ({ hostname, key }) => {
      return await new Promise<string[]>((resolve) => {
        const open = indexedDB.open('ghostchat')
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
            resolve(request.result?.entries?.map((item: { body: string }) => item.body) ?? [])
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
        await user.page.getByRole('switch', { name: /local and global/i }).click()
        await user.page.getByRole('button', { name: /ONLINE/ }).focus()
        await expect(user.page.getByText('Simulated bots', { exact: true })).toBeVisible()
        await expect(user.page.getByText('Simulated AI', { exact: true })).toBeVisible()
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
