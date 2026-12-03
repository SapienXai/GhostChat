import { browser, type Browser } from 'wxt/browser'
import { RelayTransport } from '../decentralized/RelayTransport'
import { seconds } from '../unified/protocol'
import { NEARBY_CHAT, NEARBY_PRESENCE } from './adapter'
import {
  ACTIVITY_WINDOW_SECONDS,
  ActivitySample,
  SCAN_DURATION_MS,
  selectActivityRelays,
  initialActivity,
  type ActivitySnapshot
} from './activity'
import { isRegion } from './region'
import { NEARBY_ACTIVITY_PORT } from './channel'
import type { RelayDirectory } from './directory'
import type { installNearbyFrameAccess } from './frameAccess'

type Port = Browser.runtime.Port
type CachedActivity = { observedAt: number; reached: number; rooms: ActivitySnapshot['rooms']; sample?: ActivitySample }

const SESSION_KEY = 'nearby:public-activity-v2'
const HISTORY_LIMIT = 72
const INITIAL_SCAN_MS = 10_000
const FRESH_MS = 2 * 60_000
const MAX_AGE_MS = 10 * 60_000
const MAX_LOCAL_SAMPLES = 4

export function installNearbyActivity(
  authorize: ReturnType<typeof installNearbyFrameAccess>,
  loadDirectory: () => Promise<RelayDirectory>
) {
  type Scan = { viewers: Set<Port>; close: () => void; last?: ActivitySnapshot }
  const scans = new Map<string, Scan>()
  const localSamples = new Map<string, CachedActivity>()
  // Only the public, location-independent aggregate survives a worker restart.
  let publicSample: Promise<CachedActivity | undefined> | undefined

  function readCached(key: string) {
    if (key) return Promise.resolve(localSamples.get(key))
    publicSample ??= browser.storage.session
      .get(SESSION_KEY)
      .then((values) => values[SESSION_KEY] as CachedActivity | undefined)
      .catch(() => undefined)
    return publicSample
  }

  function cache(key: string, { reached, rooms }: ActivitySnapshot, sample: ActivitySample) {
    const entry = { observedAt: Date.now(), reached, rooms }
    const inMemory = { ...entry, sample }
    if (key) {
      localSamples.delete(key)
      localSamples.set(key, inMemory)
      if (localSamples.size > MAX_LOCAL_SAMPLES) localSamples.delete(localSamples.keys().next().value!)
    } else {
      publicSample = Promise.resolve(inMemory)
      void browser.storage.session.set({ [SESSION_KEY]: entry }).catch(() => {})
    }
  }

  function fromCache({ reached, rooms }: CachedActivity, phase: ActivitySnapshot['phase']): ActivitySnapshot {
    return { phase, reached, rooms, cached: true }
  }

  function start(key: string, first: Port, previous?: CachedActivity) {
    const sample = previous?.sample ?? new ActivitySample()
    sample.beginScan()
    const relays: RelayTransport[] = []
    const viewers = new Set([first])
    const startedAt = Date.now()
    const interval = setInterval(() => {
      const phase = Date.now() - startedAt < INITIAL_SCAN_MS ? 'scanning' : 'listening'
      const snapshot = sample.snapshot(phase, seconds())
      const fallback = previous && !previous.sample && !snapshot.rooms.length
      broadcast(fallback ? fromCache(previous, phase) : { ...snapshot, cached: !!previous })
    }, 1_000)
    const deadline = setTimeout(() => finish('complete'), SCAN_DURATION_MS)
    const current: Scan = {
      viewers,
      close() {
        if (scans.get(key) !== current) return
        const partial = sample.snapshot('complete', seconds())
        if (partial.rooms.length && partial.reached && (!previous || previous.sample)) cache(key, partial, sample)
        stop()
      }
    }
    function stop() {
      clearInterval(interval)
      clearTimeout(deadline)
      scans.delete(key)
      relays.forEach((relay) => relay.close())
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
      if (!viewers.size) current.close()
    }
    function finish(phase: 'complete' | 'error') {
      stop()
      const snapshot = sample.snapshot(phase, seconds())
      if (phase === 'complete' && snapshot.reached) {
        // A restarted worker only has aggregate counts. Keep them if the relays provide no new activity.
        if (previous?.rooms.length && !previous.sample && !snapshot.rooms.length) {
          broadcast(fromCache(previous, 'complete'))
        } else {
          cache(key, snapshot, sample)
          broadcast(snapshot)
        }
      } else {
        broadcast(previous ? fromCache(previous, 'error') : { ...snapshot, phase: 'error' })
      }
    }
    scans.set(key, current)
    broadcast(previous ? fromCache(previous, 'scanning') : initialActivity)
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
            {
              kinds: [NEARBY_CHAT, NEARBY_PRESENCE],
              '#g': regions,
              since: seconds() - ACTIVITY_WINDOW_SECONDS,
              limit: HISTORY_LIMIT
            },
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
      if (attached?.viewers.delete(port) && !attached.viewers.size) attached.close()
    })
    port.onMessage.addListener(
      async (input: { type?: unknown; frameToken?: string; metro?: string; force?: unknown } | undefined) => {
        if (closed || requested || input?.type !== 'scan') return
        requested = true
        const allowed = await authorize(port.sender, input.frameToken).catch(() => false)
        if (closed) return
        const key = input.metro ?? ''
        if (!allowed || (key !== '' && (!isRegion(key) || key.length !== 4))) {
          port.postMessage({ ...initialActivity, phase: 'error' })
          return
        }
        const cached = await readCached(key)
        if (closed) return
        const age = cached ? Date.now() - cached.observedAt : Infinity
        const usable = age >= 0 && age < MAX_AGE_MS ? cached : undefined
        const existing = scans.get(key)
        if (!existing && usable && age < FRESH_MS && input.force !== true) {
          port.postMessage(fromCache(usable, 'complete'))
          return
        }
        if (existing ? existing.viewers.size >= 8 : scans.size >= 2) {
          port.postMessage(usable ? fromCache(usable, 'error') : { ...initialActivity, phase: 'error' })
          return
        }
        if (existing) {
          attached = existing
          existing.viewers.add(port)
          if (existing.last) port.postMessage(existing.last)
        } else {
          attached = start(key, port, usable)
        }
      }
    )
  })
}
