import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync } from 'node:fs'
import { join, resolve } from 'node:path'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const output = resolve('.output')
const temporary = mkdtempSync(join(output, '.zip-'))
const zipTime = new Date('2000-01-01T00:00:00Z')

function filesIn(root, directory = '') {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return filesIn(root, path)
    if (!entry.isFile()) throw new Error(`Unexpected artifact entry: ${path}`)
    return [path]
  })
}

try {
  for (const [browser, build] of Object.entries({ chrome: 'chrome-mv3', edge: 'edge-mv3', firefox: 'firefox-mv2' })) {
    const root = join(output, build)
    const paths = filesIn(root).sort()
    for (const path of paths) utimesSync(join(root, path), zipTime, zipTime)
    const name = `ghost-chat-${version}-${browser}.zip`
    const archive = join(temporary, name)
    execFileSync('zip', ['-q', '-X', '-9', archive, '-@'], {
      cwd: root,
      env: { ...process.env, TZ: 'UTC' },
      input: paths.join('\n') + '\n'
    })
    renameSync(archive, join(output, name))
  }
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
