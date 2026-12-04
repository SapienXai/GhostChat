export const FIXTURE_TITLE = 'GhostChat Acceptance Test'
export const FIXTURE_MARKER = 'ghostchat-acceptance-fixture'

export function testRoom(invitation, site) {
  const code = invitation.trim().toLowerCase()
  if (!/^[a-f0-9]{32}$/.test(code)) throw new Error('Paste the full 32-character test invitation.')
  if (!['apex', 'subdomain', 'isolated'].includes(site)) throw new Error('Choose one of the test websites.')
  const domain = `${site === 'isolated' ? 'gc-isolated-' : 'gc-'}${code}.net`
  const origin = `https://${site === 'subdomain' ? 'app.' : ''}${domain}`
  return { code, domain, origin, url: origin + '/ghostchat-physical-check' }
}
