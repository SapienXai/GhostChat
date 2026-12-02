import { browser, type Browser } from 'wxt/browser'
import { RelayTransport } from '../decentralized/RelayTransport'
import { seconds } from '../unified/protocol'
import { NEARBY_CHAT, NEARBY_PRESENCE } from './adapter'
import { ActivitySample, SCAN_DURATION_MS, selectActivityRelays, type ActivitySnapshot } from './activity'
import { NEARBY_ACTIVITY_PORT } from './channel'
import type { RelayDirectory } from './directory'
import type { installNearbyFrameAccess } from './frameAccess'

type Port = Browser.runtime.Port

export function installNearbyActivity(
  authorize: ReturnType<typeof installNearbyFrameAccess>,
  loadDirectory: () => Promise<RelayDirectory>
) {
  const viewers = new Set<Port>()
  let scan: { close: () => void } | undefined
  let last: ActivitySnapshot | undefined

  function broadcast(snapshot: ActivitySnapshot) {
    last = snapshot.phase === 'scanning' ? snapshot : undefined
    for (const viewer of viewers) viewer.postMessage(snapshot)
  }

  function start() {
    const sample = new ActivitySample()
    const relays: RelayTransport[] = []
    const interval = setInterval(() => broadcast(sample.snapshot('scanning')), 2_000)
    const deadline = setTimeout(() => finish('complete'), SCAN_DURATION_MS)
    const current = {
      close() {
        clearInterval(interval)
        clearTimeout(deadline)
        relays.forEach((relay) => relay.close())
        scan = undefined
      }
    }
    function finish(phase: 'complete' | 'error') {
      current.close()
      broadcast(sample.snapshot(phase))
    }
    scan = current
    broadcast(sample.snapshot('scanning'))
    async function openRelays() {
      try {
        const directory = await loadDirectory()
        if (scan !== current) return
        const selected = selectActivityRelays(directory)
        if (!selected.size) {
          finish('error')
          return
        }
        for (const [url, regions] of selected) {
          const subscribed = new Set(regions)
          const transport = new RelayTransport(url, (state) => {
            if (state === 'subscribed') sample.reach(regions)
          })
          relays.push(transport)
          transport.subscribe(
            'bitchat-activity',
            { kinds: [NEARBY_CHAT, NEARBY_PRESENCE], '#g': regions, limit: 0 },
            (event) => sample.observe(event, subscribed, seconds())
          )
        }
      } catch {
        if (scan === current) finish('error')
      }
    }
    void openRelays()
  }

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== NEARBY_ACTIVITY_PORT) return
    let closed = false
    let requested = false
    port.onDisconnect.addListener(() => {
      closed = true
      if (viewers.delete(port) && !viewers.size && scan) {
        scan.close()
        last = undefined
      }
    })
    port.onMessage.addListener(async (input: { type?: unknown; frameToken?: string } | undefined) => {
      if (closed || requested || input?.type !== 'scan') return
      requested = true
      const allowed = await authorize(port.sender, input.frameToken).catch(() => false)
      if (closed) return
      if (!allowed || viewers.size >= 8) {
        port.postMessage(new ActivitySample().snapshot('error'))
        return
      }

      viewers.add(port)
      if (scan) {
        if (last) port.postMessage(last)
      } else {
        start()
      }
    })
  })
}
