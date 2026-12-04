import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { join, relative, resolve } from 'node:path'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
assert.match(version, /^\d+\.\d+\.\d+$/)
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const output = resolve('.output')
const temporary = mkdtempSync(join(output, '.release-extras-'))
const time = new Date('2000-01-01T00:00:00Z')
const sourcePath = 'tools/physical-acceptance'
const chromeName = `ghost-chat-${version}-chrome.zip`
const chromeZip = join(output, chromeName)

function extractSource(directory, paths) {
  mkdirSync(directory)
  const archive = execFileSync('git', ['archive', '--format=tar', commit, '--', ...paths], {
    maxBuffer: 32 * 1024 * 1024
  })
  execFileSync('tar', ['-xf', '-', '-C', directory], { input: archive })
}

function archiveDirectory(cwd, name) {
  const entries = readdirSync(cwd, { recursive: true, withFileTypes: true })
  assert(
    entries.every((entry) => entry.isDirectory() || entry.isFile()),
    'Unexpected non-file in release archive'
  )
  const paths = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(cwd, join(entry.parentPath, entry.name)))
    .sort()
  for (const path of paths) utimesSync(join(cwd, path), time, time)
  const archive = join(temporary, name)
  execFileSync('zip', ['-q', '-X', '-9', archive, '-@'], {
    cwd,
    env: { ...process.env, TZ: 'UTC' },
    input: paths.join('\n') + '\n'
  })
  renameSync(archive, join(output, name))
}

function checksum(name) {
  const hash = createHash('sha256')
    .update(readFileSync(join(output, name)))
    .digest('hex')
  return `${hash}  ${name}\n`
}

try {
  const entries = execFileSync('unzip', ['-Z1', chromeZip], { encoding: 'utf8' }).trim().split(/\r?\n/)
  assert(entries.every((entry) => !entry.startsWith('/') && !entry.includes('\\') && !entry.split('/').includes('..')))
  const entry = execFileSync('unzip', ['-p', chromeZip, 'content-scripts/content.js'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  })
  assert(entry.includes(commit), 'Build and verify Chrome for this commit before preparing the acceptance kit')

  const raw = join(temporary, 'kit-source')
  extractSource(raw, [sourcePath])
  const source = join(raw, sourcePath)
  const kitName = `GhostChat-${version}-Physical-Acceptance`
  const kitRoot = join(temporary, 'kit')
  const kit = join(kitRoot, kitName)
  const chromeDir = join(kit, `GhostChat-${version}`)
  mkdirSync(chromeDir, { recursive: true })
  cpSync(join(source, 'runner'), join(kit, 'Acceptance-Runner'), { recursive: true })
  for (const path of ['START.html', 'guide.css']) cpSync(join(source, path), join(kit, path))
  cpSync(chromeZip, join(kit, chromeName))
  execFileSync('unzip', ['-q', chromeZip, '-d', chromeDir])
  writeFileSync(join(kit, 'BUILD-COMMIT.txt'), commit + '\n')
  writeFileSync(join(kit, 'SHA256.txt'), checksum(chromeName))
  archiveDirectory(kitRoot, kitName + '.zip')

  const reviewRoot = join(temporary, 'firefox-review')
  mkdirSync(reviewRoot)
  const review = join(reviewRoot, `GhostChat-${version}`)
  extractSource(review, [
    '.',
    ':!tools/physical-acceptance',
    ':!tests/physical-acceptance.test.mjs',
    ':!scripts/release/prepare-extras.mjs'
  ])
  assert(!readdirSync(review, { recursive: true }).some((path) => path.includes('physical-acceptance')))
  writeFileSync(join(review, 'GHOSTCHAT-SOURCE-COMMIT'), commit + '\n')
  const reviewName = `ghost-chat-${version}-amo-source.zip`
  archiveDirectory(reviewRoot, reviewName)

  const names = ['chrome', 'edge', 'firefox'].map((browser) => `ghost-chat-${version}-${browser}.zip`)
  names.push(reviewName, kitName + '.zip')
  const hashes = names.map(checksum).join('')
  writeFileSync(join(output, 'SHA256SUMS.txt'), hashes)
  process.stdout.write(hashes)
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
