import { normalizeRoomHostname } from '../../utils/roomRouting'
import type { SitePeerSnapshot, SiteStats } from './virtual'

const SITE_SNAPSHOT_TTL_MS = 90 * 60 * 1000

export const pruneSnapshots = (
  siteSnapshots: Record<string, Record<string, SitePeerSnapshot>>,
  now: number
): Record<string, Record<string, SitePeerSnapshot>> =>
  Object.fromEntries(
    Object.entries(siteSnapshots)
      .map(([origin, snapshotsByPeer]) => {
        const validSnapshotsByPeer: Record<string, SitePeerSnapshot> = Object.fromEntries(
          Object.entries(snapshotsByPeer).filter(([, snapshot]) => snapshot.sendTime >= now - SITE_SNAPSHOT_TTL_MS)
        )
        return [origin, validSnapshotsByPeer]
      })
      .filter(([, snapshotsByPeer]) => Object.keys(snapshotsByPeer).length)
  ) as Record<string, Record<string, SitePeerSnapshot>>

export const getSiteStats = (
  siteSnapshots: Record<string, Record<string, SitePeerSnapshot>>,
  now: number
): SiteStats[] => {
  const validSnapshots = pruneSnapshots(siteSnapshots, now)

  const grouped = new Map<string, Map<string, SitePeerSnapshot>>()
  for (const snapshot of Object.values(validSnapshots).flatMap(Object.values)) {
    const hostname = normalizeRoomHostname(snapshot.hostname)
    if (!hostname) continue
    const peers = grouped.get(hostname) ?? new Map<string, SitePeerSnapshot>()
    const previous = peers.get(snapshot.peerId)
    if (!previous || previous.sendTime < snapshot.sendTime) peers.set(snapshot.peerId, snapshot)
    grouped.set(hostname, peers)
  }
  const statsList: SiteStats[] = []
  grouped.forEach((peers, hostname) => {
    const snapshots = [...peers.values()]

    const latestSnapshot = snapshots.reduce((latest, snapshot) =>
      snapshot.sendTime > latest.sendTime || (snapshot.sendTime === latest.sendTime && snapshot.peerId < latest.peerId)
        ? snapshot
        : latest
    )

    statsList.push({
      origin: latestSnapshot.origin,
      hostname,
      title: latestSnapshot.title,
      icon: latestSnapshot.icon,
      description: latestSnapshot.description,
      messages24h: Math.max(...snapshots.map((snapshot) => snapshot.messages24h)),
      activeUsers: Math.max(...snapshots.map((snapshot) => snapshot.activeUsers)),
      lastActivityAt: Math.max(...snapshots.map((snapshot) => snapshot.lastActivityAt)),
      reporters: snapshots.length,
      updatedAt: latestSnapshot.sendTime
    })
  })

  return statsList.toSorted((a, b) => b.updatedAt - a.updatedAt || a.origin.localeCompare(b.origin))
}
