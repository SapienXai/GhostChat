import { browser, type Browser } from 'wxt/browser'
import { RelayTransport } from '../decentralized/RelayTransport'
import { seconds } from '../unified/protocol'
import { NEARBY_CHAT, NEARBY_PRESENCE } from './adapter'
import { ActivitySample, SCAN_DURATION_MS, selectActivityRelays, type ActivitySnapshot } from './activity'
import { isRegion } from './region'
import { NEARBY_ACTIVITY_PORT } from './channel'
import type { RelayDirectory } from './directory'
import type { installNearbyFrameAccess } from './frameAccess'

type Port = Browser.runtime.Port

export function installNearbyActivity(
  authorize: ReturnType<typeof installNearbyFrameAccess>,
  loadDirectory: () => Promise<RelayDirectory>
) {
  type Scan = { viewers: Set<Port>; close: () => void; last?: ActivitySnapshot }
  const scans = new Map<string, Scan>()

  function start(key: string, first: Port) {
    const sample = new ActivitySample()
    const relays: RelayTransport[] = []
    const viewers = new Set([first])
    const interval = setInterval(() => broadcast(sample.snapshot('scanning')), 2_000)
    const deadline = setTimeout(() => finish('complete'), SCAN_DURATION_MS)
    const current: Scan = {
      viewers,
      close() {
        clearInterval(interval)
        clearTimeout(deadline)
        relays.forEach((relay) => relay.close())
        scans.delete(key)
      }
    }
    function broadcast(snapshot: ActivitySnapshot) {
      current.last = snapshot
      for (const viewer of viewers) {
        try {
          viewer.postMessage(snapshot)
        } catch {
          viewers.delete(viewer)
        }
      }
      if (!viewers.size && scans.get(key) === current) current.close()
    }
    function finish(phase: 'complete' | 'error') {
      current.close()
      broadcast(sample.snapshot(phase))
    }
    scans.set(key, current)
    broadcast(sample.snapshot('scanning'))
    async function openRelays() {
      try {
        const directory = await loadDirectory()
        if (scans.get(key) !== current) return
        const selected = selectActivityRelays(directory, key || undefined)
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
        if (scans.get(key) === current) finish('error')
      }
    }
    void openRelays()
    return current
  }

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== NEARBY_ACTIVITY_PORT) return
    let closed = false
    let requested = false
    let attached: Scan | undefined
    port.onDisconnect.addListener(() => {
      closed = true
      if (attached?.viewers.delete(port) && !attached.viewers.size && [...scans.values()].includes(attached))
        attached.close()
    })
    port.onMessage.addListener(async (input: { type?: unknown; frameToken?: string; metro?: string } | undefined) => {
      if (closed || requested || input?.type !== 'scan') return
      requested = true
      const allowed = await authorize(port.sender, input.frameToken).catch(() => false)
      if (closed) return
      const key = input.metro ?? ''
      const existing = scans.get(key)
      if (
        !allowed ||
        (key && (!isRegion(key) || key.length !== 4)) ||
        (existing ? existing.viewers.size >= 8 : scans.size >= 2)
      ) {
        port.postMessage(new ActivitySample().snapshot('error'))
        return
      }
      if (existing) {
        attached = existing
        existing.viewers.add(port)
        if (existing.last) port.postMessage(existing.last)
      } else {
        attached = start(key, port)
      }
    })
  })
}
