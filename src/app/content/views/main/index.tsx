import { type FC, type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from 'react'
import { CompassIcon, EarthIcon, Globe2Icon, MapPinIcon } from 'lucide-react'
import { useRemeshDomain, useRemeshQuery, useRemeshSend } from 'remesh-react'
import { Button } from '@/components/ui/button'

import MessageList, { type MessageListHandle, type TimelinePosition } from '../../components/message-list'
import { DeliveryAnnouncements } from '../../components/message-delivery'
import MessageItem from '../../components/message-item'
import PromptItem from '../../components/prompt-item'
import TypingIndicator from '../../components/typing-indicator'
import UserInfoDomain from '@/domain/UserInfo'
import ChatRoomDomain from '@/domain/ChatRoom'
import MessageListDomain, { type NormalMessage, MessageType } from '@/domain/MessageList'
import VirtualRoomDomain from '@/domain/VirtualRoom'
import Leaderboard from './leaderboard'
import DiscoverRooms from './discover-rooms'
import GhostTownCtaPanel from './ghost-town-cta-panel'
import { selectSuggestedRooms, type SeedDomain } from './suggested-rooms'
import { buildSuggestedRoomSignals } from './suggested-room-signals'
import { selectActiveRooms } from './active-rooms'
import { cn, getSiteInfo } from '@/utils'
import { getRootNode } from '@/utils'
import type { RoomScope } from '@/domain/externs/ChatRoom'
import { ENABLE_GHOST_TOWN_CTA } from '@/constants/config'
import { GLOBAL_LOBBY_ROOM_ID, createDomainRoomId, exactRoomHostname } from '@/utils/roomRouting'
import seedDomains from '@/data/seedDomains.json'
import NearbyPanel from './nearby-panel'

export type MainTab = 'chat' | 'discover' | 'nearby'
type DiscoverFilter = 'rooms' | 'trending' | 'new-rising'
const tabs = [
  { value: 'local', label: 'Website', Icon: Globe2Icon },
  { value: 'global', label: 'Global', Icon: EarthIcon },
  { value: 'nearby', label: 'Nearby', Icon: MapPinIcon },
  { value: 'discover', label: 'Discover', Icon: CompassIcon }
] as const
type Destination = (typeof tabs)[number]['value']
const filters = [
  { value: 'rooms', label: 'Rooms' },
  { value: 'trending', label: 'Trending' },
  { value: 'new-rising', label: 'New & Rising' }
] as const

export interface MainProps {
  activeTab: MainTab
  onTabChange: (tab: MainTab) => void
  children: ReactNode
  historyStatus?: string
  onUseStarter: (text: string) => void
}

const MESSAGE_GROUP_GAP_MS = 2 * 60 * 1_000

const seedDomainList = seedDomains as SeedDomain[]
const CONVERSATION_STARTERS = [
  'GM! What are we watching on this project today?',
  'Hot take: this is underrated. Change my mind.',
  'What is the one metric you check first here?',
  'Anyone seeing unusual volume or just me?',
  'If you had one move today, what would it be?',
  'What is the biggest risk on this project right now?',
  'Bull case in one sentence?',
  'Bear case in one sentence?',
  'What changed here in the last 24h?',
  'One alpha, one warning. Go.'
] as const

const Main: FC<MainProps> = ({ activeTab, onTabChange, children, historyStatus, onUseStarter }) => {
  const [filter, setFilter] = useState<DiscoverFilter>('rooms')
  const send = useRemeshSend()
  const messageListDomain = useRemeshDomain(MessageListDomain())
  const chatRoomDomain = useRemeshDomain(ChatRoomDomain())
  const virtualRoomDomain = useRemeshDomain(VirtualRoomDomain())
  const userInfoDomain = useRemeshDomain(UserInfoDomain())
  const userInfo = useRemeshQuery(userInfoDomain.query.UserInfoQuery())
  const localConnection = useRemeshQuery(chatRoomDomain.query.ConnectionStateQuery())
  const globalConnection = useRemeshQuery(virtualRoomDomain.query.ConnectionStateQuery())
  const virtualUserList = useRemeshQuery(virtualRoomDomain.query.UserListQuery())
  const globalTextMessageList = useRemeshQuery(virtualRoomDomain.query.GlobalTextMessageListQuery())
  const siteStats = useRemeshQuery(virtualRoomDomain.query.SiteStatsQuery())
  const siteInfo = getSiteInfo()
  const roomScope = useRemeshQuery(chatRoomDomain.query.RoomScopeQuery())
  const activeLocalRoomId = useRemeshQuery(chatRoomDomain.query.ActiveLocalRoomIdQuery())
  const currentDomainRoomId = createDomainRoomId(siteInfo.hostname)
  const _messageList = useRemeshQuery(messageListDomain.query.ListQuery())
  const localMessageList = useMemo(
    () =>
      _messageList
        .map((message) => {
          if (message.type === MessageType.Normal) {
            const likeUsers = Array.isArray(message.likeUsers) ? message.likeUsers : []
            const hateUsers = Array.isArray(message.hateUsers) ? message.hateUsers : []
            const virtualUser = virtualUserList.find((user) => user.userId === message.userId)
            const fallbackFromInfo = (() => {
              if (!virtualUser) return undefined
              if (typeof message.peerId === 'string') {
                const byPeer = virtualUser.fromInfos.find((fromInfo) => fromInfo.peerId === message.peerId)
                if (byPeer) return byPeer
              }
              return virtualUser.fromInfos[0]
            })()
            const mergedFromInfo =
              message.fromInfo &&
              typeof message.fromInfo.href === 'string' &&
              typeof message.fromInfo.hostname === 'string' &&
              typeof message.fromInfo.origin === 'string' &&
              typeof message.fromInfo.title === 'string'
                ? message.fromInfo
                : fallbackFromInfo
            return {
              ...message,
              username:
                typeof message.username === 'string' && message.username.trim().length > 0
                  ? message.username
                  : 'Unknown',
              userAvatar: typeof message.userAvatar === 'string' ? message.userAvatar : '',
              body: typeof message.body === 'string' ? message.body : '',
              atUsers: Array.isArray(message.atUsers) ? message.atUsers : [],
              fromInfo: mergedFromInfo,
              likeUsers,
              hateUsers,
              like: likeUsers.some((likeUser) => likeUser.userId === userInfo?.id),
              hate: hateUsers.some((hateUser) => hateUser.userId === userInfo?.id)
            }
          }
          return {
            ...message,
            username:
              typeof message.username === 'string' && message.username.trim().length > 0 ? message.username : 'Unknown',
            userAvatar: typeof message.userAvatar === 'string' ? message.userAvatar : '',
            body: typeof message.body === 'string' ? message.body : ''
          }
        })
        .filter((message) => {
          if (message.type === MessageType.Normal && message.roomScope === 'global') {
            return false
          }

          if (typeof message.localRoomId === 'string') {
            return message.localRoomId === activeLocalRoomId
          }

          return activeLocalRoomId === currentDomainRoomId
        })
        .toSorted((a, b) => a.sendTime - b.sendTime || a.id.localeCompare(b.id)),
    [_messageList, activeLocalRoomId, currentDomainRoomId, userInfo?.id, virtualUserList]
  )
  const globalMessageList = useMemo(
    () =>
      globalTextMessageList
        .map((message) => ({
          ...message,
          username:
            typeof message.username === 'string' && message.username.trim().length > 0 ? message.username : 'Unknown',
          userAvatar: typeof message.userAvatar === 'string' ? message.userAvatar : '',
          body: typeof message.body === 'string' ? message.body : '',
          atUsers: Array.isArray(message.atUsers) ? message.atUsers : [],
          fromInfo:
            message.fromInfo &&
            typeof message.fromInfo.href === 'string' &&
            typeof message.fromInfo.hostname === 'string' &&
            typeof message.fromInfo.origin === 'string' &&
            typeof message.fromInfo.title === 'string'
              ? message.fromInfo
              : undefined,
          likeUsers: [],
          hateUsers: [],
          like: false,
          hate: false
        }))
        .toSorted((a, b) => a.sendTime - b.sendTime || a.id.localeCompare(b.id)),
    [globalTextMessageList]
  )
  const localCombinedMessageList = useMemo(() => {
    const localScopedGlobalMessageList =
      activeLocalRoomId !== currentDomainRoomId
        ? []
        : globalMessageList.filter((message) => {
            const origin = message.fromInfo?.origin
            const hostname = message.fromInfo?.hostname
            if (typeof origin === 'string' && origin.length) {
              return origin === siteInfo.origin
            }
            return typeof hostname === 'string' && hostname.length ? hostname === siteInfo.hostname : false
          })

    const merged = new Map<string, (typeof localMessageList)[number]>()
    for (const message of localScopedGlobalMessageList) {
      merged.set(message.id, message)
    }
    for (const message of localMessageList) {
      merged.set(message.id, message)
    }
    return [...merged.values()].toSorted((a, b) => a.sendTime - b.sendTime || a.id.localeCompare(b.id))
  }, [activeLocalRoomId, currentDomainRoomId, globalMessageList, localMessageList, siteInfo.hostname, siteInfo.origin])

  const dateByIndex = useMemo(() => {
    return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  }, [])
  const messageList = roomScope === 'global' ? globalMessageList : localCombinedMessageList

  const handleLikeChange = (messageId: string) => {
    send(chatRoomDomain.command.SendLikeMessageCommand(messageId))
  }

  const handleHateChange = (messageId: string) => {
    send(chatRoomDomain.command.SendHateMessageCommand(messageId))
  }

  const handleScopeChange = (scope: RoomScope) => {
    send(chatRoomDomain.command.SwitchRoomScopeCommand(scope))
  }

  const handleReplyTarget = (message: NormalMessage) => {
    send(
      chatRoomDomain.command.SetReplyTargetCommand({
        id: message.id,
        userId: message.userId,
        username: message.username,
        userAvatar: message.userAvatar,
        body: message.body
      })
    )
  }

  const listRef = useRef<MessageListHandle>(null)
  const timelinePositions = useRef(new Map<string, TimelinePosition>())
  const timelineKey = roomScope === 'global' ? 'global' : activeLocalRoomId
  const selectedDestination = activeTab === 'chat' ? roomScope : activeTab
  const selectDestination = (destination: Destination) => {
    if (activeTab === 'chat' && destination !== roomScope) listRef.current?.rememberPosition()
    if (destination === 'discover' || destination === 'nearby') {
      onTabChange(destination)
    } else {
      handleScopeChange(destination)
      onTabChange('chat')
    }
  }
  const openNearby = () => {
    selectDestination('nearby')
    getRootNode().querySelector<HTMLButtonElement>('#ghostchat-tab-nearby')?.focus()
  }
  const messageIndices = useMemo(() => new Map(messageList.map((message, index) => [message.id, index])), [messageList])
  const handleReplyNavigate = (messageId: string) => {
    const index = messageIndices.get(messageId)
    if (index !== undefined) listRef.current?.goToMessage(index)
  }
  const isGlobalScope = roomScope === 'global'
  const connection = isGlobalScope ? globalConnection : localConnection
  const isEmptyRoom = !messageList.some((message) => message.type === MessageType.Normal)
  const lastStarterIndexRef = useRef(-1)

  const suggestedRooms = useMemo(
    () =>
      selectSuggestedRooms({
        seedDomains: seedDomainList,
        currentHostname: siteInfo.hostname,
        count: 3
      }),
    [siteInfo.hostname]
  )
  const suggestedRoomsWithSignals = useMemo(
    () =>
      buildSuggestedRoomSignals({
        rooms: suggestedRooms,
        siteStats,
        globalMessages: globalTextMessageList
      }),
    [globalTextMessageList, siteStats, suggestedRooms]
  )
  const activeRooms = useMemo(
    () =>
      selectActiveRooms({
        virtualUsers: virtualUserList,
        currentHostname: siteInfo.hostname,
        siteStats,
        globalMessages: globalTextMessageList,
        count: 5
      }),
    [globalTextMessageList, siteInfo.hostname, siteStats, virtualUserList]
  )

  const handleUseStarter = () => {
    let index = Math.floor(Math.random() * CONVERSATION_STARTERS.length)
    if (index === lastStarterIndexRef.current) index = (index + 1) % CONVERSATION_STARTERS.length
    lastStarterIndexRef.current = index
    onUseStarter(CONVERSATION_STARTERS[index]!)
  }

  const handleJoinGlobalLobby = () => {
    listRef.current?.rememberPosition()
    send(chatRoomDomain.command.RouteToRoomCommand(GLOBAL_LOBBY_ROOM_ID))
    onTabChange('chat')
  }

  const handleJoinSuggestedRoom = (hostname: string) => {
    const normalizedHostname = exactRoomHostname(hostname)
    if (!normalizedHostname) return
    window.open(`https://${normalizedHostname}`, '_blank', 'noopener,noreferrer')
  }

  const focusComposer = () => {
    getRootNode().querySelector<HTMLTextAreaElement>('[data-ghostchat-message-input="true"]')?.focus()
  }

  const changeTabByKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = tabs.findIndex((tab) => tab.value === event.currentTarget.dataset.destination)
    const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!direction && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const next =
      tabs[
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? tabs.length - 1
            : (index + direction + tabs.length) % tabs.length
      ]!
    selectDestination(next.value)
    getRootNode().querySelector<HTMLButtonElement>(`#ghostchat-tab-${next.value}`)?.focus()
  }

  const renderMessage = (message: (typeof messageList)[number], index: number) => {
    const time = new Date(message.sendTime)
    const previousTime = new Date(messageList[index - 1]?.sendTime ?? Number.NaN)
    const dateDivider = Number.isFinite(time.getTime()) && time.toDateString() !== previousTime.toDateString()
    const divider = dateDivider && index > 0 && (
      <div className="gc-muted flex items-center gap-2 px-2 pb-1 pt-3 text-[11px] before:h-px before:flex-1 before:bg-[var(--gc-line)] after:h-px after:flex-1 after:bg-[var(--gc-line)]">
        <time dateTime={time.toISOString()}>{dateByIndex.format(time)}</time>
      </div>
    )
    if (message.type === MessageType.Normal) {
      const previous = messageList[index - 1]
      const grouped =
        !dateDivider &&
        previous?.type === MessageType.Normal &&
        previous.userId === message.userId &&
        previous.username === message.username &&
        (previous.roomScope ?? 'local') === (message.roomScope ?? 'local') &&
        previous.fromInfo?.origin === message.fromInfo?.origin &&
        message.sendTime - previous.sendTime <= MESSAGE_GROUP_GAP_MS

      return (
        <div key={message.id}>
          {divider}
          <MessageItem
            data={message}
            grouped={grouped}
            index={index}
            like={message.like}
            hate={message.hate}
            isOwnMessage={message.userId === userInfo?.id}
            showSourceInfo={roomScope === 'global' || message.roomScope === 'global'}
            onLikeChange={
              roomScope === 'local' && message.roomScope !== 'global' ? () => handleLikeChange(message.id) : undefined
            }
            onHateChange={
              roomScope === 'local' && message.roomScope !== 'global' ? () => handleHateChange(message.id) : undefined
            }
            onReply={() => {
              handleReplyTarget(message)
              focusComposer()
            }}
            onReplyNavigate={message.reply && messageIndices.has(message.reply.id) ? handleReplyNavigate : undefined}
            className={
              index === messageList.length - 1
                ? 'motion-safe:duration-150 motion-safe:animate-in motion-safe:fade-in-0'
                : undefined
            }
          />
        </div>
      )
    } else {
      return (
        <PromptItem
          key={message.id}
          data={message}
          className={`${index === 0 ? 'pt-4' : ''} ${index === messageList.length - 1 ? 'pb-4' : ''}`}
        />
      )
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <nav
        aria-label="GhostChat destinations"
        className="gc-toolbar flex shrink-0 items-center gap-1.5 border-b px-2 py-1.5"
      >
        <div role="tablist" aria-label="GhostChat" className="grid min-w-0 flex-1 grid-cols-4 gap-0.5">
          {tabs.map(({ value, label, Icon }) => (
            <Button
              key={value}
              id={`ghostchat-tab-${value}`}
              data-destination={value}
              type="button"
              role="tab"
              aria-selected={selectedDestination === value}
              aria-controls={
                value === 'local' || value === 'global' ? 'ghostchat-view-chat' : `ghostchat-view-${value}`
              }
              tabIndex={selectedDestination === value ? 0 : -1}
              variant="ghost"
              className="gc-rail-button h-8 justify-center gap-1 rounded-lg px-1 text-[11px] font-semibold has-[>svg]:px-1"
              onKeyDown={changeTabByKey}
              onClick={() => selectDestination(value)}
            >
              <Icon className="gc-rail-icon size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{label}</span>
            </Button>
          ))}
        </div>
      </nav>
      <section
        id="ghostchat-view-chat"
        role="tabpanel"
        aria-labelledby={`ghostchat-tab-${roomScope}`}
        hidden={activeTab !== 'chat'}
        className={cn('min-h-0 flex-1 flex-col', activeTab === 'chat' && 'flex')}
      >
        {historyStatus && (
          <p role="status" className="shrink-0 px-3 py-1 text-xs text-slate-600 dark:text-slate-300">
            {historyStatus}
          </p>
        )}
        <MessageList
          key={`history:${timelineKey}`}
          positions={timelinePositions.current}
          room={timelineKey}
          ref={listRef}
          messages={messageList}
          renderMessage={renderMessage}
          footer={<TypingIndicator />}
          empty={
            ENABLE_GHOST_TOWN_CTA &&
            isEmptyRoom &&
            !historyStatus && (
              <GhostTownCtaPanel
                connection={connection}
                isGlobal={isGlobalScope}
                onWrite={focusComposer}
                onUseStarter={handleUseStarter}
                onDiscover={() => {
                  setFilter('rooms')
                  onTabChange('discover')
                  window.requestAnimationFrame(() =>
                    getRootNode().querySelector<HTMLButtonElement>('#ghostchat-tab-discover')?.focus()
                  )
                }}
                onJoinGlobal={handleJoinGlobalLobby}
                onNearby={openNearby}
              />
            )
          }
        />
        {!historyStatus && (
          <DeliveryAnnouncements key={`receipt:${timelineKey}`} messages={messageList} userId={userInfo?.id} />
        )}
        {children}
      </section>
      <section
        id="ghostchat-view-nearby"
        role="tabpanel"
        aria-labelledby="ghostchat-tab-nearby"
        hidden={activeTab !== 'nearby'}
        className={cn('min-h-0 flex-1 flex-col', activeTab === 'nearby' && 'flex')}
      >
        {activeTab === 'nearby' && <NearbyPanel />}
      </section>
      <section
        id="ghostchat-view-discover"
        role="tabpanel"
        aria-labelledby="ghostchat-tab-discover"
        hidden={activeTab !== 'discover'}
        className={cn('min-h-0 flex-1 flex-col', activeTab === 'discover' && 'flex')}
      >
        {activeTab === 'discover' && (
          <>
            <div role="group" aria-label="Discovery filter" className="flex shrink-0 flex-wrap gap-1 px-3 pb-1 pt-3">
              {filters.map(({ value, label }) => (
                <Button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  size="xs"
                  variant={filter === value ? 'secondary' : 'ghost'}
                  className="h-7 text-xs"
                  onClick={() => setFilter(value)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <p className="px-4 pt-1 text-xs text-slate-600 dark:text-slate-300">Rooms open in a new tab.</p>
            {filter === 'rooms' ? (
              <DiscoverRooms
                activeRooms={activeRooms}
                suggestedRooms={suggestedRoomsWithSignals}
                onOpen={handleJoinSuggestedRoom}
              />
            ) : (
              <Leaderboard siteStats={siteStats} mode={filter} />
            )}
          </>
        )}
      </section>
    </div>
  )
}

Main.displayName = 'Main'

export default Main
