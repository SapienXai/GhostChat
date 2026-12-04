import { installProbe } from './probe.js'
import { compareReports, percentile } from './reports.js'
import { FIXTURE_MARKER, FIXTURE_TITLE, testRoom } from './room.js'

/* global chrome */

const panel = document.querySelector('#setup')
const invite = document.querySelector('#invite')
const manual = document.querySelector('#manual')
const start = document.querySelector('#run')
const stop = document.querySelector('#stop')
const download = document.querySelector('#download')
const back = document.querySelector('#back')
const status = document.querySelector('#status')
const metrics = document.querySelector('#metrics')
const instructions = document.querySelector('#instructions')
const initialInstructions = instructions.textContent
const sent = new Set()
let session
let snapshot
let elapsed
let busy = false
let polling
let finished = false

function fixtureDocument(tag) {
  return btoa(
    '<!doctype html><html lang="en"><meta charset="utf-8">' +
      `<meta name="${FIXTURE_MARKER}" content="${tag}"><title>${FIXTURE_TITLE}</title>` +
      '<h1>GhostChat test website</h1><p>Open the ghost widget. In Website chat, exchange one ordinary message with the other tester. Then return to the acceptance runner.</p></html>'
  )
}
const dash = (value) => (value === null || value === undefined ? '—' : value + ' ms')
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const cd = (current, method, params = {}) => chrome.debugger.sendCommand(current.target, method, params)
const announce = (text) => {
  status.textContent = text
}

function render() {
  const ours = snapshot?.records.filter((record) => record.role === session?.role && sent.has(record.seq)) ?? []
  const incoming = snapshot?.records.filter((record) => record.role !== session?.role) ?? []
  const acks = ours.filter((record) => record.state === 'acknowledged')
  const samples = acks.map((record) => record.ackMs).filter(Number.isFinite)
  const duplicates = [...ours, ...incoming].reduce((count, record) => count + record.copies - 1, 0)
  if (session)
    metrics.textContent = [
      `Discovery ${dash(snapshot?.discoveryMs)} · people shown ${snapshot?.peerCount ?? 0}`,
      `Reconnect times: ${snapshot?.recoveries?.map(dash).join(', ') || '—'}`,
      `Sent ${sent.size}/${session.planned} · ACKs ${acks.length} · peer messages observed ${incoming.length} · duplicates ${duplicates}`,
      `ACK p50 ${dash(percentile(samples, 0.5))} · p95 ${dash(percentile(samples, 0.95))}`
    ].join('\n')
  const active = session?.active === true
  start.disabled =
    !active ||
    !snapshot?.website ||
    !manual.checked ||
    busy ||
    sent.size > 0 ||
    (session.scenario !== 'isolation' && !snapshot.online)
  stop.disabled = !active
  back.disabled = !active
  download.disabled = !session || !snapshot
}

async function evaluate(current, expression) {
  const result = await cd(current, 'Runtime.evaluate', { expression, returnByValue: true })
  if (result.exceptionDetails) throw new Error('Could not inspect the test page.')
  return result.result.value
}

async function refresh(current) {
  if (!current.active || session !== current) return undefined
  if (!current.refreshing) {
    current.refreshing = (async () => {
      const next = await evaluate(current, 'window.ghostChatAcceptanceProbe?.snapshot()')
      if (!current.active || session !== current) return undefined
      if (next) {
        snapshot = next
        render()
      }
      return next
    })().finally(() => {
      current.refreshing = undefined
    })
  }
  return current.refreshing
}

function report() {
  const records = snapshot?.records ?? []
  const own = new Map(records.filter((row) => row.role === session.role).map((row) => [row.seq, row]))
  return {
    schema: 'ghostchat-physical-acceptance-v1',
    test: session.tag,
    role: session.role,
    scenario: session.scenario,
    site: session.variant,
    roomClass: session.variant === 'isolated' ? 'isolated' : 'shared',
    installedVersionReported: session.version,
    chromeMajor: Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? 0),
    planned: session.planned,
    manualChecked: manual.checked,
    discoveryMs: snapshot?.discoveryMs ?? null,
    recoveryMs: snapshot?.recoveries ?? [],
    peopleVisible: snapshot?.peerCount ?? 0,
    batchElapsedMs: elapsed ?? null,
    finished,
    sent: [...sent].map((seq) => ({ seq, state: own.get(seq)?.state ?? null, ackMs: own.get(seq)?.ackMs ?? null })),
    received: records
      .filter((row) => row.role !== session.role)
      .map((row) => ({
        from: row.role,
        seq: row.seq,
        copies: row.copies
      }))
  }
}

async function clearImpairment(current) {
  if (current.scenario === 'artico-off') {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [current.target.tabId] }).catch(() => {})
  }
}

async function close(current) {
  if (!current?.active) return
  current.active = false
  clearInterval(polling)
  manual.disabled = true
  for (const control of panel.elements) control.disabled = false
  await clearImpairment(current)
  try {
    await chrome.tabs.remove(current.target.tabId)
  } catch {
    /* Already closed. */
  }
  render()
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const current = session
  if (!current?.active || source.tabId !== current.target.tabId) return
  if (method === 'Fetch.requestPaused') {
    const request = { requestId: params.requestId }
    const matches =
      params.resourceType === 'Document' && params.request.url === current.url && params.request.method === 'GET'
    const action = matches
      ? cd(current, 'Fetch.fulfillRequest', {
          ...request,
          responseCode: 200,
          body: fixtureDocument(current.tag),
          responseHeaders: [
            { name: 'Content-Type', value: 'text/html; charset=utf-8' },
            { name: 'Content-Security-Policy', value: "script-src 'none'; connect-src 'none'; frame-ancestors 'none'" }
          ]
        })
      : cd(current, 'Fetch.failRequest', { ...request, errorReason: 'BlockedByClient' })
    void action.catch(() => {})
  } else if (
    method === 'Page.frameNavigated' &&
    !params.frame.parentId &&
    ![current.url, 'about:blank'].includes(params.frame.url)
  ) {
    current.active = false
    clearInterval(polling)
    manual.disabled = true
    for (const control of panel.elements) control.disabled = false
    void clearImpairment(current)
    void chrome.debugger.detach(current.target).catch(() => {})
    announce('The test tab navigated away. The runner detached.')
    render()
  }
})

chrome.debugger.onDetach.addListener((source) => {
  if (!session?.active || source.tabId !== session.target.tabId) return
  session.active = false
  void clearImpairment(session)
  clearInterval(polling)
  manual.disabled = true
  for (const control of panel.elements) control.disabled = false
  announce('Chrome ended the test session. Download the partial report or open a new test.')
  render()
})

async function openTest(settings) {
  if (busy || session?.active) return
  const role = settings.get('role')
  const variant = settings.get('variant')
  const { code, domain, origin, url } = testRoom(settings.get('invite'), variant)
  const scenario = settings.get('scenario')
  const planned = scenario === 'isolation' ? 3 : Number(settings.get('size'))
  if (role === 'C' && scenario !== 'three-peers') throw new Error('Choose A or B for a two-computer test.')
  if (variant === 'isolated' && scenario !== 'isolation') throw new Error('Use a shared website for this scenario.')
  busy = true
  let current
  try {
    const tagBytes = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode('GhostChat acceptance report ' + code)
    )
    const tag = Array.from(new Uint8Array(tagBytes).slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('')
    for (const control of panel.elements) control.disabled = true
    const tab = await chrome.tabs.create({ url: 'about:blank', active: true })
    current = {
      target: { tabId: tab.id },
      url,
      tag,
      role,
      variant,
      scenario,
      planned,
      version: settings.get('version'),
      active: true
    }
    session = current
    snapshot = undefined
    elapsed = undefined
    sent.clear()
    finished = false
    manual.checked = false
    await chrome.debugger.attach(current.target, '1.3')
    await cd(current, 'Page.enable')
    await cd(current, 'Fetch.enable', {
      patterns: [
        { urlPattern: '*', resourceType: 'Document', requestStage: 'Request' },
        { urlPattern: origin + '/*', requestStage: 'Request' }
      ]
    })
    if (scenario === 'artico-off') {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [tab.id],
        addRules: [
          {
            id: tab.id,
            action: { type: 'block' },
            condition: { tabIds: [tab.id], requestDomains: ['0.artico.dev'], resourceTypes: ['websocket'] }
          }
        ]
      })
    }
    const fixture = { url, domain, tag, title: FIXTURE_TITLE, marker: FIXTURE_MARKER }
    await cd(current, 'Page.addScriptToEvaluateOnNewDocument', {
      source: `addEventListener('DOMContentLoaded', () => (${installProbe})(${JSON.stringify(fixture)}), { once: true })`
    })
    const navigation = await cd(current, 'Page.navigate', { url })
    if (navigation.errorText) throw new Error('Chrome could not open the isolated test website.')
    instructions.textContent =
      scenario === 'isolation'
        ? 'Send one ordinary Website message and confirm it does not reach the other website. Return here and run the three-message isolation check.'
        : initialInstructions
    manual.disabled = false
    polling = setInterval(() => void refresh(current).catch(() => {}), 350)
    announce('Test website open. Complete the ordinary Website message check.')
  } catch (error) {
    if (current) await close(current)
    for (const control of panel.elements) control.disabled = false
    throw error
  } finally {
    busy = false
    render()
  }
}

async function sendOne(current, seq) {
  const ready = await evaluate(current, 'window.ghostChatAcceptanceProbe?.prepare()')
  if (!current.active || !ready) throw new Error('Open the original Website room and leave the test composer empty.')
  const text = `GC-${current.tag}-${current.role}-${String(seq).padStart(2, '0')}`
  await cd(current, 'Input.insertText', { text })
  if (!current.active) return
  const canSend = await evaluate(current, `window.ghostChatAcceptanceProbe?.canSend(${JSON.stringify(text)})`)
  if (!current.active || !canSend) throw new Error('The test room or composer changed. The batch was stopped.')
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }
  await cd(current, 'Input.dispatchKeyEvent', { ...key, type: 'rawKeyDown' })
  sent.add(seq)
  await cd(current, 'Input.dispatchKeyEvent', { ...key, type: 'keyUp' })
  render()
}

async function runBatch() {
  const current = session
  if (busy || start.disabled || !current?.active) return
  busy = true
  render()
  const started = performance.now()
  let missed = 0
  try {
    for (let seq = 1; seq <= current.planned && current.active; seq++) {
      announce(`Sending message ${seq} of ${current.planned}.`)
      await sendOne(current, seq)
      let result
      const deadline = performance.now() + 33_000
      while (current.active && performance.now() < deadline) {
        const latest = await refresh(current)
        result = latest?.records.find((entry) => entry.role === current.role && entry.seq === seq)?.state
        if (['acknowledged', 'local', 'unconfirmed'].includes(result)) break
        await pause(125)
      }
      if (current.active && !result) throw new Error('No outgoing message row was observed. Save the partial report.')
      missed = result === 'acknowledged' || current.scenario === 'isolation' ? 0 : missed + 1
      if (missed >= 3) throw new Error('Three consecutive messages lack a recipient ACK. Save the partial report.')
    }
    if (current.active) {
      announce('Local batch finished. Keep this tab open until all computers finish, then download your report.')
      finished = sent.size === current.planned
    }
  } catch (error) {
    if (current.active) announce(error.message)
  } finally {
    elapsed = Math.round(performance.now() - started)
    busy = false
    render()
  }
}

document.querySelector('#create').addEventListener('click', () => {
  invite.value = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  invite.removeAttribute('aria-invalid')
})
async function copyInvite() {
  if (!invite.value) {
    invite.focus()
    return
  }
  try {
    await navigator.clipboard.writeText(invite.value)
    announce('Invite copied.')
  } catch {
    invite.select()
    announce('Copy the selected invite.')
  }
}
if ('CommandEvent' in window)
  document.addEventListener(
    'command',
    (event) => {
      if (event.command === '--copy' && event.target === invite) void copyInvite()
    },
    true
  )
else document.querySelector('#copy').addEventListener('click', copyInvite)
invite.addEventListener('input', () => invite.removeAttribute('aria-invalid'))
invite.addEventListener('invalid', () => invite.setAttribute('aria-invalid', 'true'))
panel.addEventListener('submit', async (event) => {
  event.preventDefault()
  try {
    await openTest(new FormData(panel))
  } catch (error) {
    announce(error.message)
  }
})
manual.addEventListener('change', render)
start.addEventListener('click', (event) => {
  if (event.isTrusted) void runBatch()
})
back.addEventListener('click', () => void chrome.tabs.update(session.target.tabId, { active: true }).catch(() => {}))
stop.addEventListener('click', async () => {
  await close(session)
  announce('Test website closed. The last observed results are available below.')
})
download.addEventListener('click', async () => {
  if (session.active) await refresh(session).catch(() => {})
  const blob = new Blob([JSON.stringify(report(), null, 2) + '\n'], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = Object.assign(document.createElement('a'), {
    href: url,
    download: `ghostchat-acceptance-${session.role}.json`
  })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
})
document.querySelector('#files').addEventListener('change', async (event) => {
  const output = document.querySelector('#comparison')
  try {
    const files = [...event.target.files]
    if (files.length > 3 || files.some((file) => file.size > 128 * 1024)) throw new Error('Invalid report size')
    output.textContent = compareReports(await Promise.all(files.map(async (file) => JSON.parse(await file.text()))))
  } catch {
    output.textContent = 'Select up to three valid GhostChat acceptance JSON reports.'
  }
})
