import type { Event } from 'nostr-tools/pure'
import { readNearby } from './adapter'
import { selectNearbyRelays, type RelayDirectory } from './directory'
import { cities, regionAt } from './region'

export const SCAN_DURATION_MS = 90_000
export const ACTIVITY_WINDOW_SECONDS = 10 * 60
const MAX_RELAYS = 6
const MAX_ROOMS = 384
const TOP_ROOMS_PER_SECTION = 10
const MAX_IDENTITIES_PER_ROOM = 512

// Geographic anchors diversify relay selection. Any supported public room can appear in the results.
const relayAnchorCities = new Set([
  'Istanbul, Türkiye',
  'London, UK',
  'Berlin, Germany',
  'Paris, France',
  'New York, USA',
  'San Francisco, USA',
  'Tokyo, Japan',
  'São Paulo, Brazil'
])

const relayAnchorRegions = cities
  .filter(([name]) => relayAnchorCities.has(name))
  .map(([, lat, lon]) => regionAt(lat, lon)!.slice(0, 2))

export type RoomActivity = { region: string; authors: number; identities: number }
type IdentityActivity = { lastSeen: number; lastWrite?: number }
export type ActivitySnapshot = {
  phase: 'scanning' | 'listening' | 'complete' | 'error'
  reached: number
  rooms: RoomActivity[]
  cached?: boolean
}

export const initialActivity: ActivitySnapshot = { phase: 'scanning', reached: 0, rooms: [] }

export function localActivityRegions(metro?: string) {
  return metro ? [metro, metro.slice(0, 2)] : []
}

export function selectActivityRelays(directory: RelayDirectory, metro?: string) {
  const local = localActivityRegions(metro)
  const regions = new Set([...local, ...relayAnchorRegions])
  const offers = new Map<string, string[]>()
  for (const region of regions) {
    for (const url of selectNearbyRelays(region, directory)) {
      const regions = offers.get(url) ?? []
      regions.push(region)
      offers.set(url, regions)
    }
  }

  // Favor broader coverage before spending the remaining connection budget on overlap.
  const covered = new Set<string>()
  const selected = new Map<string, string[]>()
  while (offers.size && selected.size < MAX_RELAYS) {
    let best: [string, string[]] | undefined
    let gain = -1
    for (const offer of offers) {
      const newCoverage = offer[1].reduce(
        (score, region) => score + (covered.has(region) ? 0 : local.includes(region) ? 8 : 1),
        0
      )
      if (newCoverage > gain || (newCoverage === gain && offer[1].length > best![1].length)) {
        best = offer
        gain = newCoverage
      }
    }
    const [url, regions] = best!
    offers.delete(url)
    selected.set(url, regions)
    regions.forEach((region) => covered.add(region))
  }
  return selected
}

export class ActivitySample {
  private readonly relays = new Set<string>()
  private readonly rooms = new Map<string, Map<string, IdentityActivity>>()

  beginScan() {
    this.relays.clear()
  }

  reach(relay: string) {
    this.relays.add(relay)
  }

  observe(event: Event, now: number, subscribed?: ReadonlySet<string>) {
    const tag = Array.isArray(event?.tags) ? event.tags.find((tag) => Array.isArray(tag) && tag[0] === 'g') : undefined
    const region = tag?.[1]
    if (!region || (subscribed && !subscribed.has(region))) return false
    const valid = readNearby(event, region, now, ACTIVITY_WINDOW_SECONDS)
    if (!valid) return false

    if (!this.rooms.has(region) && this.rooms.size >= MAX_ROOMS) {
      if (valid.presence) return true
      const cutoff = now - ACTIVITY_WINDOW_SECONDS
      const quiet = [...this.rooms].find(([, identities]) =>
        [...identities.values()].every(({ lastWrite }) => (lastWrite ?? 0) < cutoff)
      )
      if (!quiet) return true
      this.rooms.delete(quiet[0])
    }
    const identities = this.rooms.get(region) ?? new Map<string, IdentityActivity>()
    if (!identities.has(valid.author) && identities.size >= MAX_IDENTITIES_PER_ROOM) {
      if (valid.presence) return true
      const quiet = [...identities].find(([, { lastWrite }]) => (lastWrite ?? 0) < now - ACTIVITY_WINDOW_SECONDS)
      if (!quiet) return true
      identities.delete(quiet[0])
    }
    const activity = identities.get(valid.author)
    const time = valid.time / 1000
    identities.set(valid.author, {
      lastSeen: Math.max(time, activity?.lastSeen ?? 0),
      lastWrite: valid.presence ? activity?.lastWrite : Math.max(time, activity?.lastWrite ?? 0)
    })
    this.rooms.set(region, identities)
    return true
  }

  snapshot(phase: ActivitySnapshot['phase'], now: number, local: string[] = []): ActivitySnapshot {
    const cutoff = now - ACTIVITY_WINDOW_SECONDS
    const rooms: RoomActivity[] = []
    for (const [region, identities] of this.rooms) {
      let authors = 0
      for (const [author, { lastSeen, lastWrite }] of identities) {
        if (lastSeen < cutoff) identities.delete(author)
        else if (lastWrite !== undefined && lastWrite >= cutoff) authors++
      }
      if (identities.size) rooms.push({ region, authors, identities: identities.size })
      else this.rooms.delete(region)
    }
    rooms.sort((a, b) => b.authors - a.authors || b.identities - a.identities || a.region.localeCompare(b.region))
    const nearby = rooms.filter(({ region }) => local.includes(region))
    const elsewhere = rooms.filter(({ region }) => !local.includes(region))
    return {
      phase,
      reached: this.relays.size,
      rooms: [
        ...nearby,
        ...elsewhere.filter(({ authors }) => authors > 0).slice(0, TOP_ROOMS_PER_SECTION),
        ...elsewhere.filter(({ authors }) => authors === 0).slice(0, TOP_ROOMS_PER_SECTION)
      ]
    }
  }
}
