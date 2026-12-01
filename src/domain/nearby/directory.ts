import { regionCenter } from './region'

export type RelayDirectory = [string, number, number][][]
const radians = Math.PI / 180
const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/

export function selectNearbyRelays(region: string, directories: RelayDirectory) {
  const { latitude, longitude } = regionCenter(region)
  const lat = latitude * radians
  const selections = directories.map((directory) =>
    directory
      .filter(([host]) => hostname.test(host))
      .map(([host, relayLat, relayLon]) => ({
        host,
        score:
          Math.sin(lat) * Math.sin(relayLat * radians) +
          Math.cos(lat) * Math.cos(relayLat * radians) * Math.cos((relayLon - longitude) * radians)
      }))
      .sort((a, b) => b.score - a.score || a.host.localeCompare(b.host))
  )
  const hosts = new Set<string>()
  // Preserve the first five of each upstream directory when they overlap.
  // When they diverge, preserve the highest-ranked endpoints from both clients.
  for (let rank = 0; rank < 5 && hosts.size < 6; rank++) {
    for (const selection of selections) {
      const host = selection[rank]?.host
      if (host && hosts.size < 6) hosts.add(host)
    }
  }
  return [...hosts].map((host) => 'wss://' + host)
}
