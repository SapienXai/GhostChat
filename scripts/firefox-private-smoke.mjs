import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const archive = resolve(process.env.GHOSTCHAT_FIREFOX_ZIP ?? `.output/ghost-chat-${version}-firefox.zip`)
const driverBinary = process.env.GHOSTCHAT_GECKODRIVER ?? 'geckodriver'
const addon = 'ghostchat@sapienx.app'

async function until(check, timeout = 20_000) {
  const deadline = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await wait(150)
  } while (Date.now() < deadline)
  throw new Error('Firefox did not reach the expected state')
}

async function openFirefox() {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  await new Promise((done) => listener.close(done))
  const driver = spawn(driverBinary, ['--port', String(port), '--allow-system-access'], { stdio: 'inherit' })
  const root = `http://127.0.0.1:${port}`
  let session
  async function command(method, path, body, prefix = session ? '/session/' + session : '') {
    const response = await fetch(root + prefix + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000)
    })
    const { value } = await response.json()
    if (!response.ok) throw new Error(`${method} ${path}: ${value?.message}`)
    return value
  }
  async function close() {
    try {
      if (session) await command('DELETE', '')
    } finally {
      driver.kill()
    }
  }
  try {
    await until(
      () =>
        fetch(root + '/status')
          .then((response) => response.ok)
          .catch(() => false),
      5000
    )
    const created = await command('POST', '/session', {
      capabilities: {
        alwaysMatch: {
          browserName: 'firefox',
          'moz:firefoxOptions': {
            ...(process.env.GHOSTCHAT_FIREFOX_BINARY ? { binary: process.env.GHOSTCHAT_FIREFOX_BINARY } : {}),
            args: ['-headless']
          }
        }
      }
    })
    session = created.sessionId
    assert.equal(await command('POST', '/moz/addon/install', { path: archive, temporary: true }), addon)
    const evaluate = (script, ...args) => command('POST', '/execute/sync', { script, args })
    await command('POST', '/moz/context', { context: 'chrome' })
    const options = await evaluate('return WebExtensionPolicy.getByID(arguments[0]).getURL("options.html")', addon)
    await command('POST', '/moz/context', { context: 'content' })
    await command('POST', '/url', { url: options })
    assert.equal(await evaluate('return browser.runtime.getManifest().version'), version)
    console.log(`Firefox ${created.capabilities.browserVersion} installed exact GhostChat ${version} archive`)
    return { evaluate, close }
  } catch (error) {
    await close()
    throw error
  }
}

const click = (client, name) =>
  client.evaluate(
    `
  const button = [...document.querySelectorAll('summary, button')].find(el => el.textContent.trim() === arguments[0]);
  if (!button || button.disabled) return false;
  button.click();
  return true;
`,
    name
  )
const field = (client, name, value) =>
  client.evaluate(
    `
  const label = [...document.querySelectorAll('label')].find(el => el.firstElementChild?.textContent.trim() === arguments[0]);
  const input = label?.control;
  if (!input || input.matches(':disabled')) return null;
  if (typeof arguments[1] === 'string') {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, arguments[1]);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  }
  return input.value;
`,
    name,
    value ?? null
  )
const status = (client, text) =>
  client.evaluate(
    `
  return [...document.querySelectorAll('[aria-label="Transport status"] li')].some(el => el.textContent.trim() === arguments[0])
`,
    text
  )
const entry = (client, text, state) =>
  client.evaluate(
    `
  const entries = [...document.querySelectorAll('[aria-label="Private messages"] li')]
    .filter(el => el.querySelector('p').textContent === arguments[0]);
  return entries.length === 1 && entries[0].lastElementChild.textContent.includes(arguments[1]);
`,
    text,
    state
  )

const clients = []
try {
  clients.push(await openFirefox())
  clients.push(await openFirefox())
  const keys = await Promise.all(
    clients.map(async (client) => {
      await until(() => click(client, 'Experimental private network'))
      await until(() => click(client, 'Show my public key'))
      return until(() => field(client, 'Your public key'))
    })
  )
  assert.notEqual(...keys)
  for (const [mode, path] of [
    ['webrtc', 'WebRTC'],
    ['nostr', 'Nostr']
  ]) {
    await Promise.all(
      clients.map(async (client, index) => {
        await field(client, 'Peer public key', keys[1 - index])
        await field(client, 'Transport', mode)
        await until(() => click(client, 'Start private session'))
        await until(() => status(client, mode === 'webrtc' ? 'WebRTC · channel ready' : 'nostr.oxtr.dev · subscribed'))
      })
    )
    for (const i of [0, 1]) {
      const sender = clients[i]
      const receiver = clients[1 - i]
      const text = `synthetic Firefox ${path} ${crypto.randomUUID()}`
      await field(sender, 'Private message', text)
      await until(() => click(sender, 'Send private message'))
      await until(() => entry(receiver, text, 'Received via ' + path))
      await until(() => entry(sender, text, 'Delivered via ' + path))
    }
    console.log(`Firefox private ${path}: two-way authenticated delivery and one copy per recipient`)
    await Promise.all(clients.map((client) => until(() => click(client, 'Stop private session'))))
  }
} finally {
  await Promise.allSettled(clients.map((client) => client.close()))
}
