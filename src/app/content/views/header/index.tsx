import { useEffect, useState } from 'react'
import { EllipsisIcon, Globe2Icon, Settings2Icon, ShieldIcon } from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { ActionMenu, ActionMenuContent, ActionMenuItem, ActionMenuTrigger } from '../../components/action-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import Link from '@/components/link'
import { cn, getRiskAssessment, getSiteInfo } from '@/utils'
import { parseRoomId } from '@/utils/roomRouting'
import { useRemeshDomain, useRemeshQuery } from 'remesh-react'
import ChatRoomDomain from '@/domain/ChatRoom'
import VirtualRoomDomain, { type FromInfo, type RoomUser } from '@/domain/VirtualRoom'
import { observeWalletInfo, type WalletInfo } from '@/utils/getWalletInfo'
import { detectWeb3Context, getChainIcon, getPlatformIcon } from '@/utils/detectWeb3'
import { EVENT } from '@/constants/event'
import { messenger } from '@/messenger'
import SocialLinks from './social-links'
import {
  createNextSimulatedPresenceState,
  createSimulatedPresenceState,
  EMPTY_SIMULATED_PRESENCE_STATE,
  ENABLE_SIMULATED_PRESENCE,
  getRandomPresenceRefreshMs,
  type SimulatedPresenceCharacter
} from './simulated-presence'

const panelStyle =
  'max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-24px)] gc-menu overflow-y-auto p-3 motion-reduce:animate-none'
const subtext = 'text-xs text-slate-600 dark:text-slate-300'

function SimulatedGroup({ label, characters }: { label: string; characters: SimulatedPresenceCharacter[] }) {
  return (
    <section className="border-t border-slate-200 pt-2 dark:border-slate-700">
      <h3 className="mb-1 flex justify-between text-xs font-semibold">
        <span>{label}</span>
        <span className={subtext}>{characters.length}</span>
      </h3>
      <ul>
        {characters.map((character) => (
          <li key={character.id} className="flex min-w-0 items-center gap-2 py-1">
            <Avatar className="size-5 shrink-0">
              <AvatarImage src={character.avatar} alt="" />
              <AvatarFallback>{character.name.at(0)}</AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1 truncate text-xs">{character.name}</span>
            <span className="shrink-0 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] capitalize text-sky-800 dark:bg-sky-950 dark:text-sky-200">
              {character.status}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export default function Header({
  onConnectionSettings,
  nearby = false
}: {
  onConnectionSettings?: () => void
  nearby?: boolean
}) {
  const site = getSiteInfo()
  const web3 = detectWeb3Context()
  const local = useRemeshDomain(ChatRoomDomain())
  const virtual = useRemeshDomain(VirtualRoomDomain())
  const localUsers = useRemeshQuery(local.query.UserListQuery())
  const globalUsers = useRemeshQuery(virtual.query.UserListQuery())
  const awayUsers = useRemeshQuery(local.query.AwayUsersQuery())
  const localConnection = useRemeshQuery(local.query.ConnectionStateQuery())
  const globalConnection = useRemeshQuery(virtual.query.ConnectionStateQuery())
  const scope = useRemeshQuery(local.query.RoomScopeQuery())
  const localRoom = parseRoomId(useRemeshQuery(local.query.ActiveLocalRoomIdQuery()))
  const isGlobal = scope === 'global'
  const roomName = nearby
    ? site.hostname
    : isGlobal
      ? 'Global lobby'
      : localRoom?.type === 'domain'
        ? localRoom.hostname
        : site.hostname
  const state = isGlobal ? globalConnection : localConnection
  const users = isGlobal ? globalUsers : localUsers
  const status = {
    offline: 'Offline',
    connecting: 'Connecting',
    'signaling-ready': 'Joining room',
    joined: 'Waiting for peers',
    handshaking: 'Verifying peers',
    'peer-ready': 'Connected',
    reconnecting: 'Reconnecting',
    failed: 'Could not connect'
  }[state]

  const [simulated, setSimulated] = useState(() =>
    ENABLE_SIMULATED_PRESENCE ? createSimulatedPresenceState() : EMPTY_SIMULATED_PRESENCE_STATE
  )
  const [wallet, setWallet] = useState<WalletInfo>()
  useEffect(() => observeWalletInfo(setWallet), [])
  useEffect(() => {
    if (!ENABLE_SIMULATED_PRESENCE) return
    let timer: number
    const schedule = () => {
      timer = window.setTimeout(() => {
        setSimulated((previous) => createNextSimulatedPresenceState(previous))
        schedule()
      }, getRandomPresenceRefreshMs())
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [])

  const groups = new Map<string, { site: FromInfo; users: Set<RoomUser> }>()
  for (const user of globalUsers) {
    for (const source of user.fromInfos) {
      if (!source.origin) continue
      const group = groups.get(source.origin) ?? { site: source, users: new Set<RoomUser>() }
      group.users.add(user)
      groups.set(source.origin, group)
    }
  }
  const sharedSites = [...groups.values()].sort((a, b) => b.users.size - a.users.size)
  const presence = isGlobal ? simulated.global : simulated.local
  const countLabel = users.length === 1 ? '1 person here' : `${users.length} people here`
  const risk = getRiskAssessment({ siteInfo: site, web3, walletInfo: wallet })

  return (
    <header className="gc-toolbar shrink-0 border-b px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-1">
        <Avatar className="gc-icon-tile mr-1.5 size-9 shrink-0 rounded-[11px]">
          {(!isGlobal || nearby) && <AvatarImage src={site.icon} alt="" />}
          <AvatarFallback className="rounded-lg bg-transparent">
            <Globe2Icon className="size-4" aria-hidden="true" />
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                title={roomName}
                className="block h-auto max-w-full truncate rounded-md p-0 text-left text-[13px] leading-5 font-semibold hover:bg-transparent"
              >
                {roomName}
              </Button>
            </PopoverTrigger>
            <PopoverContent aria-label="Room and site context" align="start" className={panelStyle}>
              <p className="break-all text-sm font-semibold">{roomName}</p>
              {(isGlobal || roomName !== site.hostname) && (
                <p className={cn(subtext, 'mt-1 break-all')}>Current page on {site.hostname}</p>
              )}
              <div className="mt-2">
                <SocialLinks siteInfo={site} />
              </div>
              <h3 className="mb-1 mt-3 text-xs font-semibold">Sites shared in Global</h3>
              {sharedSites.length ? (
                <ul className="divide-y divide-slate-200 dark:divide-slate-700">
                  {sharedSites.map(({ site: source, users: siteUsers }) => (
                    <li key={source.origin}>
                      <Link href={source.origin} className="flex min-w-0 justify-between gap-2 py-2 text-xs">
                        <span className="min-w-0 truncate">{source.hostname}</span>
                        <span className="shrink-0">
                          {siteUsers.size} {siteUsers.size === 1 ? 'person' : 'people'}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={subtext}>No participants have shared a site.</p>
              )}
            </PopoverContent>
          </Popover>
          {nearby ? (
            <p className={cn(subtext, 'leading-6')}>Current site</p>
          ) : (
            <div className="flex flex-wrap items-center gap-x-1">
              <span
                role="status"
                className={cn(subtext, 'inline-flex items-center gap-1.5 whitespace-nowrap')}
                title={state === 'peer-ready' ? 'At least one other participant is reachable' : undefined}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-1.5 rounded-full',
                    state === 'peer-ready' ? 'bg-emerald-600' : state === 'failed' ? 'bg-rose-600' : 'bg-slate-400'
                  )}
                />
                {status}
              </span>
              <span aria-hidden="true" className={subtext}>
                ·
              </span>
              <Popover>
                <PopoverTrigger asChild>
                  <Button type="button" variant="ghost" className={cn(subtext, 'h-6 rounded-md px-1 font-medium')}>
                    {countLabel}
                  </Button>
                </PopoverTrigger>
                <PopoverContent aria-label="Room presence" align="start" className={cn(panelStyle, 'w-64 space-y-3')}>
                  <section>
                    <h2 className="text-sm font-semibold">
                      Humans <span className={subtext}>{users.length}</span>
                    </h2>
                    <p className={cn(subtext, 'mb-1')}>Includes you when you’re in the room.</p>
                    <ul>
                      {users.map((user) => (
                        <li key={user.userId} className="flex min-w-0 items-center gap-2 py-1 text-xs">
                          <Avatar className="size-5 shrink-0">
                            <AvatarImage src={user.userAvatar} alt="" />
                            <AvatarFallback>{user.username.at(0)}</AvatarFallback>
                          </Avatar>
                          <span className="min-w-0 truncate">{user.username}</span>
                          {!isGlobal && awayUsers.some((away) => away.userId === user.userId) && (
                            <span className={subtext}>(Away)</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                  {ENABLE_SIMULATED_PRESENCE && (
                    <>
                      <SimulatedGroup label="Simulated bots" characters={presence.botsOnline} />
                      <SimulatedGroup label="Simulated AI" characters={presence.aiOnline} />
                    </>
                  )}
                </PopoverContent>
              </Popover>
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center">
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label="Site signals"
                title="Site signals"
              >
                <ShieldIcon aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent aria-label="Site signals" align="end" className={panelStyle}>
              <h2 className="text-sm font-semibold">Site signals for this page</h2>
              <p className={cn(subtext, 'mt-1 break-all')}>{site.hostname}</p>
              {web3.isWeb3Site && (
                <p className={cn(subtext, 'mt-2')}>
                  {getPlatformIcon(web3.platform)} {web3.platform}
                  {web3.chain && (
                    <>
                      {' '}
                      · {getChainIcon(web3.chain)} {web3.chain}
                    </>
                  )}
                </p>
              )}
              <p className="mt-3 text-sm font-medium">
                {risk.level === 'UNKNOWN'
                  ? 'Insufficient data'
                  : `${risk.score}/100 · ${risk.level.toLowerCase()} risk signals`}
              </p>
              <p className={cn(subtext, 'mt-1')}>
                Page and URL heuristics. They do not verify safety or audit smart contracts.
              </p>
              <div className="mt-3 divide-y divide-slate-200 dark:divide-slate-700">
                {risk.reasons.map((reason) => (
                  <div key={reason.label} className="py-1.5">
                    <div className="flex justify-between gap-2 text-xs font-medium">
                      <span>{reason.label}</span>
                      <span className="shrink-0">
                        {reason.impact === 0 ? 'Context' : reason.impact > 0 ? `+${reason.impact}` : reason.impact}
                      </span>
                    </div>
                    <p className={subtext}>{reason.detail}</p>
                  </div>
                ))}
              </div>
            </PopoverContent>
          </Popover>
          <ActionMenu>
            <ActionMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label="Room options"
                title="Room options"
              >
                <EllipsisIcon aria-hidden="true" />
              </Button>
            </ActionMenuTrigger>
            <ActionMenuContent align="end">
              <ActionMenuItem
                onSelect={() => void messenger.sendMessage(EVENT.OPTIONS_PAGE_OPEN, undefined).catch(() => {})}
              >
                <Settings2Icon aria-hidden="true" />
                Settings
              </ActionMenuItem>
              {onConnectionSettings && (
                <ActionMenuItem onSelect={onConnectionSettings}>Connection privacy</ActionMenuItem>
              )}
            </ActionMenuContent>
          </ActionMenu>
        </div>
      </div>
    </header>
  )
}
