import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { SiteStats } from '@/domain/VirtualRoom'
import { ArrowUpRightIcon } from 'lucide-react'
import { type FC, useMemo } from 'react'
import seedDomains from '@/data/seedDomains.json'
import type { SeedDomain } from './suggested-rooms'
import { exactRoomHostname, normalizeRoomHostname } from '@/utils/roomRouting'
import ProjectIcon from './project-icon'

interface LeaderboardProject {
  id: string
  name: string
  hostname: string
  origin: string
  categoryLabel: string
  chainLabel: string
  sourceLabel: string
  sourceRank?: number
  featured?: boolean
  rank?: number
  tvlUsd?: number
  activeUsers: number
  messages24h: number
  lastActivityAt?: number
  trendScore: number
  risingScore: number
  tier: ProjectTier
}

type ProjectTier = 'blue-chip' | 'established' | 'rising'

const seedDomainList = seedDomains as SeedDomain[]

const formatCategoryLabel = (value: string) =>
  value
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')

const formatUsdCompact = (value?: number) => {
  if (!Number.isFinite(value) || !value || value <= 0) return 'n/a'
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(value >= 10_000_000_000 ? 0 : 1)}B`
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`
  if (value >= 1_000) return `$${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}K`
  return `$${Math.round(value)}`
}

const getRelativeLastActive = (lastActivityAt?: number) => {
  if (!lastActivityAt) return 'quiet'
  const diffMinutes = Math.max(0, Math.floor((Date.now() - lastActivityAt) / 60000))
  if (diffMinutes < 1) return 'just now'
  if (diffMinutes < 60) return `${diffMinutes}m ago`
  const diffHours = Math.floor(diffMinutes / 60)
  if (diffHours < 24) return `${diffHours}h ago`
  return `${Math.floor(diffHours / 24)}d ago`
}

const getTierFromRank = (sourceRank?: number): ProjectTier => {
  if (typeof sourceRank !== 'number' || !Number.isFinite(sourceRank)) return 'established'
  if (sourceRank <= 20) return 'blue-chip'
  if (sourceRank <= 90) return 'established'
  return 'rising'
}

const getTierLabel = (tier: ProjectTier) =>
  ({
    'blue-chip': 'Blue Chip',
    established: 'Established',
    rising: 'Rising'
  })[tier]

const resolveChainLabel = (seed: SeedDomain) => {
  if (typeof seed.chain === 'string' && seed.chain.trim().length > 0) return seed.chain.trim()
  if (Array.isArray(seed.chains) && seed.chains.length > 0) return seed.chains.slice(0, 2).join(' / ')
  return 'Unknown'
}

const getTrendScore = ({
  activeUsers,
  messages24h,
  lastActivityAt,
  tvlUsd,
  sourceRank,
  now
}: {
  activeUsers: number
  messages24h: number
  lastActivityAt?: number
  tvlUsd?: number
  sourceRank?: number
  now: number
}) => {
  const inactivityMinutes = lastActivityAt ? Math.max(0, Math.floor((now - lastActivityAt) / 60000)) : Infinity
  const recencyBoost = Number.isFinite(inactivityMinutes) ? Math.max(0, 60 - inactivityMinutes) : 0
  const tvlBoost = tvlUsd && tvlUsd > 0 ? Math.log10(tvlUsd + 1) * 8 : 0
  const rankBoost = sourceRank && sourceRank > 0 ? Math.max(0, 140 - sourceRank) / 4 : 0
  return Math.round(activeUsers * 24 + messages24h * 1.2 + recencyBoost + tvlBoost + rankBoost)
}

const getRisingScore = ({
  activeUsers,
  messages24h,
  lastActivityAt,
  tvlUsd,
  sourceRank,
  now
}: {
  activeUsers: number
  messages24h: number
  lastActivityAt?: number
  tvlUsd?: number
  sourceRank?: number
  now: number
}) => {
  const inactivityMinutes = lastActivityAt ? Math.max(0, Math.floor((now - lastActivityAt) / 60000)) : Infinity
  const recencyBoost = Number.isFinite(inactivityMinutes) ? Math.max(0, 90 - inactivityMinutes) : 0
  const underdogBoost = sourceRank && sourceRank > 0 ? Math.min(45, Math.max(0, sourceRank - 20) * 0.45) : 18
  const tvlPenalty = tvlUsd && tvlUsd > 0 ? Math.min(35, Math.log10(tvlUsd + 1) * 2.5) : 0
  return Math.round(activeUsers * 28 + messages24h * 1.4 + recencyBoost * 1.2 + underdogBoost - tvlPenalty)
}

const buildProjects = (siteStats: SiteStats[]): LeaderboardProject[] => {
  const now = Date.now()
  const statsByHostname = new Map(
    siteStats
      .map((stats) => [normalizeRoomHostname(stats.hostname), stats] as const)
      .filter(([hostname]) => Boolean(hostname))
  )

  return seedDomainList
    .map((seed) => {
      const hostname = normalizeRoomHostname(seed.hostname)
      if (!hostname) return null
      const stats = statsByHostname.get(hostname)
      const activeUsers = Math.max(0, stats?.activeUsers ?? 0)
      const messages24h = Math.max(0, stats?.messages24h ?? 0)
      const lastActivityAt = stats?.lastActivityAt

      const project: LeaderboardProject = {
        id: seed.hostname,
        name: seed.project?.trim() || hostname,
        hostname,
        origin: `https://${exactRoomHostname(seed.hostname) || hostname}`,
        categoryLabel: formatCategoryLabel(seed.category || 'Web3'),
        chainLabel: resolveChainLabel(seed),
        sourceLabel: seed.source?.toUpperCase() || 'ON-CHAIN',
        sourceRank: seed.sourceRank,
        featured: seed.featured,
        tvlUsd: typeof seed.tvlUsd === 'number' ? seed.tvlUsd : undefined,
        activeUsers,
        messages24h,
        lastActivityAt,
        trendScore: getTrendScore({
          activeUsers,
          messages24h,
          lastActivityAt,
          tvlUsd: seed.tvlUsd,
          sourceRank: seed.sourceRank,
          now
        }),
        risingScore: getRisingScore({
          activeUsers,
          messages24h,
          lastActivityAt,
          tvlUsd: seed.tvlUsd,
          sourceRank: seed.sourceRank,
          now
        }),
        tier: getTierFromRank(seed.sourceRank)
      }

      return project
    })
    .filter((project): project is LeaderboardProject => Boolean(project))
}

export interface LeaderboardProps {
  siteStats: SiteStats[]
  mode: 'trending' | 'new-rising'
}

const Leaderboard: FC<LeaderboardProps> = ({ siteStats, mode }) => {
  const projects = useMemo(() => {
    const base = buildProjects(siteStats)
    const featured = base.filter((project) => project.featured)
    const ranked = base.filter((project) => !project.featured)
    const sorted =
      mode === 'trending'
        ? ranked.toSorted((a, b) => b.trendScore - a.trendScore)
        : ranked.toSorted((a, b) => b.risingScore - a.risingScore)
    return [...featured, ...sorted.map((project, index) => ({ ...project, rank: index + 1 }))].slice(0, 12)
  }, [mode, siteStats])

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="px-4 py-3">
        <h2 className="text-sm font-semibold">
          {mode === 'trending' ? 'Global Trending Projects' : 'New & Rising Projects'}
        </h2>
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
          Uses shared room activity and a curated project snapshot. TVL is from the snapshot.
        </p>
        <ol className="mt-2 divide-y divide-slate-200 dark:divide-slate-800">
          {projects.map((project) => (
            <li key={project.id} className="py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-5 shrink-0 text-right text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {project.rank}
                </span>
                <ProjectIcon hostname={project.hostname} />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-baseline gap-2">
                    <p className="truncate text-sm font-semibold" title={project.name}>
                      {project.name}
                    </p>
                    {project.featured && <span className="gc-muted shrink-0 text-[11px]">Featured</span>}
                  </div>
                  <p className="truncate text-xs text-slate-600 dark:text-slate-300">{project.hostname}</p>
                </div>
                <Button asChild size="xs" variant="ghost">
                  <a
                    href={project.origin}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Visit ${project.name} in a new tab`}
                  >
                    Visit <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
                  </a>
                </Button>
              </div>
              <details className="ml-16 mt-1 text-xs text-slate-600 dark:text-slate-300">
                <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-sky-700 dark:focus-visible:outline-sky-300">
                  {project.activeUsers
                    ? `${project.activeUsers} active · ${getRelativeLastActive(project.lastActivityAt)}`
                    : 'Project details'}
                </summary>
                <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
                  <dt>Project</dt>
                  <dd>
                    {getTierLabel(project.tier)} · {project.categoryLabel} · {project.chainLabel}
                  </dd>
                  <dt>Snapshot</dt>
                  <dd>
                    {project.sourceLabel}
                    {project.sourceRank ? ` · Rank ${project.sourceRank}` : ''} · TVL {formatUsdCompact(project.tvlUsd)}
                  </dd>
                  <dt>Room activity</dt>
                  <dd>
                    {project.activeUsers || project.messages24h
                      ? `${project.activeUsers} active · ${project.messages24h} messages in 24h`
                      : 'No shared activity'}
                  </dd>
                </dl>
              </details>
            </li>
          ))}
        </ol>
      </div>
    </ScrollArea>
  )
}

Leaderboard.displayName = 'Leaderboard'

export default Leaderboard
