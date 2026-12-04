export function installProbe({ url, domain, tag, title, marker }) {
  const isTestDocument = () =>
    window.top === window &&
    location.href === url &&
    document.title === title &&
    document.querySelector(`meta[name="${marker}"]`)?.content === tag
  if (!isTestDocument()) return false
  if (window.ghostChatAcceptanceProbe?.tag === tag) return true

  const records = new Map()
  let start
  let connected
  let interrupted
  const recoveries = []
  let peerCount = 0
  let observer
  let observedRoot
  const pattern = new RegExp(String.raw`^GC-${tag}-([ABC])-(\d{2})$`)
  const root = () => document.querySelector('ghost-chat')?.shadowRoot

  function status() {
    const shadow = root()
    const composer = shadow?.querySelector(`textarea[aria-label="Message to ${domain}"]`)
    const website = Boolean(isTestDocument() && composer?.getClientRects().length)
    if (website) start ??= performance.now()
    const online =
      website &&
      [...shadow.querySelectorAll('[role="status"]')].some((node) =>
        ['Connected', 'P2P Ready'].includes(node.textContent.trim())
      )
    if (online) {
      connected ??= performance.now()
      if (interrupted !== undefined) {
        recoveries.push(Math.round(performance.now() - interrupted))
        if (recoveries.length > 10) recoveries.shift()
        interrupted = undefined
      }
    } else if (website && connected !== undefined) interrupted ??= performance.now()
    if (website) {
      const count = [...shadow.querySelectorAll('button')]
        .map((button) => button.textContent.trim())
        .find((label) => /^\d+ (?:person|people) here$/.test(label))
      peerCount = count ? Number.parseInt(count, 10) : 0
    }
    return { website, online: Boolean(online), composer }
  }

  function observe() {
    const shadow = root()
    if (!shadow) return
    if (observedRoot !== shadow) {
      observer?.disconnect()
      observer = new MutationObserver(scan)
      observer.observe(shadow, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['data-delivery', 'data-message-id']
      })
      observedRoot = shadow
    }
  }

  function scan() {
    const { website } = status()
    if (!website) return
    const now = performance.now()
    for (const row of observedRoot.querySelectorAll('[data-message-id]')) {
      if (!row.getClientRects().length) continue
      const match = [...row.querySelectorAll('p')]
        .map((paragraph) => pattern.exec(paragraph.textContent.trim()))
        .find(Boolean)
      if (!match) continue
      const seq = Number(match[2])
      if (seq < 1 || seq > 50) continue
      const [role, id] = [match[1], row.dataset.messageId]
      const key = role + seq
      const record = records.get(key) ?? { role, seq, ids: new Set(), first: now, ack: null, state: null }
      record.ids.add(id)
      const delivery = row.querySelector('[data-delivery]')?.getAttribute('data-delivery')
      if (delivery === 'acknowledged') record.ack ??= now
      if (['sending', 'acknowledged', 'unconfirmed', 'local'].includes(delivery)) record.state = delivery
      records.set(key, record)
    }
  }

  window.ghostChatAcceptanceProbe = Object.freeze({
    tag,
    snapshot() {
      observe()
      if (observedRoot) scan()
      const { website, online } = status()
      return {
        website,
        online,
        peerCount,
        recoveries,
        discoveryMs: connected === undefined || start === undefined ? null : Math.round(connected - start),
        records: [...records.values()].map(({ role, seq, ids, first, ack, state }) => ({
          role,
          seq,
          copies: ids.size,
          ackMs: ack === null ? null : Math.round(ack - first),
          state
        }))
      }
    },
    prepare() {
      const { website, composer } = status()
      if (!website || !composer || composer.value.trim()) return false
      composer.focus()
      return root().activeElement === composer
    },
    canSend(text) {
      const { website, composer } = status()
      return Boolean(
        website && composer && root().activeElement === composer && composer.value === text && pattern.test(text)
      )
    }
  })
  return true
}
