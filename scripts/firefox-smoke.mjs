import { firefox } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const wxtRequire = createRequire(import.meta.resolve('wxt'))
const remoteUrl = new URL('./lib/firefox/remote.js', pathToFileURL(wxtRequire.resolve('web-ext-run')))
const { connectWithMaxRetries, findFreeTcpPort } = await import(remoteUrl.href)
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const profile = await mkdtemp(join(tmpdir(), 'ghostchat-firefox-'))
let context
let remote

try {
  const port = await findFreeTcpPort()
  context = await firefox.launchPersistentContext(profile, {
    headless: true,
    args: ['-start-debugger-server', String(port)],
    firefoxUserPrefs: {
      'devtools.debugger.remote-enabled': true,
      'devtools.debugger.prompt-connection': false,
      'devtools.debugger.force-local': true
    }
  })
  remote = await connectWithMaxRetries({ port, maxRetries: 30 })
  await remote.installTemporaryAddon(resolve(`.output/ghost-chat-${version}-firefox.zip`), false)
  await remote.getInstalledAddon('ghostchat@sapienx.app')

  await context.route('https://firefox.ghostchat-test.example/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<title>Firefox test</title><body>Firefox distribution test</body>'
    })
  )
  const [page] = context.pages()
  await page.goto('https://firefox.ghostchat-test.example/')
  await page.getByRole('button', { name: 'Open GhostChat' }).click({ timeout: 10_000 })
  await page.getByText('Site signals', { exact: true }).waitFor({ timeout: 5000 })
  console.log(`Firefox ${context.browser()?.version() ?? ''}: GhostChat ${version} ZIP installed and opened`)
} finally {
  remote?.disconnect()
  await context?.close()
  await rm(profile, { force: true, recursive: true })
}
