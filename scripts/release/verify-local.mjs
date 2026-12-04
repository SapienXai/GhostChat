import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const commit =
  process.env.GHOSTCHAT_SOURCE_COMMIT ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
assert.match(commit, /^[a-f0-9]{40}$/)
const updates = JSON.parse(readFileSync('public/update.json', 'utf8'))
assert.match(updates.version, /^\d+\.\d+\.\d+$/)
assert.equal(updates.downloadUrl, updates.downloads.chrome)
const releases = 'https://github.com/SapienXai/GhostChat/releases'
assert.equal(updates.notesUrl, `${releases}/tag/v${updates.version}`)

function unzip(file, ...args) {
  return execFileSync('unzip', [...args, file], { encoding: 'utf8' })
}

for (const [browser, mv] of Object.entries({ chrome: 3, edge: 3, firefox: 2 })) {
  assert.equal(
    updates.downloads[browser],
    `${releases}/download/v${updates.version}/ghost-chat-${updates.version}-${browser}.zip`
  )
  const file = `.output/ghost-chat-${version}-${browser}.zip`
  unzip(file, '-tq')
  const paths = new Set(unzip(file, '-Z1').trim().split(/\r?\n/))
  assert(
    ![...paths].some((path) =>
      /(?:^|\/)(?:Acceptance-Runner|physical-acceptance|START\.html|runner\.html)(?:\/|$)/i.test(path)
    ),
    `${browser} contains physical acceptance kit files`
  )
  const readEntry = (path) => execFileSync('unzip', ['-p', file, path], { maxBuffer: 16 * 1024 * 1024 })
  const bundledUpdates = JSON.parse(readEntry('update.json').toString('utf8'))
  const manifest = JSON.parse(readEntry('manifest.json').toString('utf8'))
  assert.deepEqual(bundledUpdates, updates)
  assert.equal(manifest.name, 'GhostChat')
  assert.equal(manifest.version, version)
  assert.equal(manifest.manifest_version, mv)
  assert.deepEqual(manifest.permissions.filter((item) => !item.includes('://')).sort(), [
    'notifications',
    'storage',
    'tabs'
  ])
  assert(paths.has(manifest.options_ui.page))
  assert.deepEqual(manifest.optional_permissions, ['geolocation'])
  const resources = manifest.web_accessible_resources.flatMap((entry) =>
    typeof entry === 'string' ? [entry] : entry.resources
  )
  for (const path of [
    'nearby.html',
    'nearby-location.html',
    'nearby-relays.json',
    'nearby-relays-LICENSE.txt',
    'nearby-places.json'
  ]) {
    assert(paths.has(path))
    assert(!resources.includes(path))
  }
  assert(paths.has('nearby-widget.html') && resources.includes('nearby-widget.html'))
  const background = mv === 3 ? [manifest.background.service_worker] : manifest.background.scripts
  if (mv === 3) assert.equal(manifest.background.service_worker, `background-${version}.js`)
  for (const path of [...background, ...manifest.content_scripts.flatMap((script) => script.js)])
    assert(paths.has(path))
  for (const [size, path] of Object.entries(manifest.icons)) {
    assert(paths.has(path))
    const png = readEntry(path)
    assert.equal(png.readUInt32BE(16), Number(size))
    assert.equal(png.readUInt32BE(20), Number(size))
  }
  if (browser === 'firefox') assert.equal(manifest.browser_specific_settings.gecko.id, 'ghostchat@sapienx.app')
  const launcher = 'ghostchat_transparent.webm'
  assert(paths.has(launcher) && resources.includes(launcher), browser + ' is missing the accessible launcher video')
  assert.deepEqual(readEntry(launcher), readFileSync('public/' + launcher))
  const content = readEntry('content-scripts/content.js').toString('utf8')
  assert(content.includes('https://0.artico.dev:443'), `${browser} is missing production signaling`)
  assert(content.includes(commit), `${browser} is missing build commit ${commit}`)
  assert(!/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/.test(content), `${browser} contains a loopback endpoint`)
  const zip = readFileSync(file)
  console.log(`${browser} MV${mv} ${zip.length} bytes sha256 ${createHash('sha256').update(zip).digest('hex')}`)
}
