import { type FC, type KeyboardEvent, type ReactNode, useCallback, useMemo, useRef, useState } from 'react'
import { CompassIcon, MessageCircleIcon } from 'lucide-react'
import { useRemeshDomain, useRemeshQuery, useRemeshSend } from 'remesh-react'
import { Button } from '@/components/ui/button'

import MessageList from '../../components/message-list'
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
import { GLOBAL_LOBBY_ROOM_ID, createDomainRoomId, normalizeRoomHostname } from '@/utils/roomRouting'
import seedDomains from '@/data/seedDomains.json'
import { nanoid } from 'nanoid'

export type MainTab = 'chat' | 'discover'
type DiscoverFilter = 'rooms' | 'trending' | 'new-rising'
const tabs = [
  { value: 'chat', label: 'Chat', Icon: MessageCircleIcon },
  { value: 'discover', label: 'Discover', Icon: CompassIcon }
] as const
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

const Main: FC<MainProps> = ({ activeTab, onTabChange, children, historyStatus }) => {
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
  const localMessageList = _messageList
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
            typeof message.username === 'string' && message.username.trim().length > 0 ? message.username : 'Unknown',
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
    .toSorted((a, b) => a.sendTime - b.sendTime || a.id.localeCompare(b.id))
  const globalMessageList = globalTextMessageList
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
    .toSorted((a, b) => a.sendTime - b.sendTime || a.id.localeCompare(b.id))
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
  const localCombinedMessageList = (() => {
    const merged = new Map<string, (typeof localMessageList)[number]>()
    for (const message of localScopedGlobalMessageList) {
      merged.set(message.id, message)
    }
    for (const message of localMessageList) {
      merged.set(message.id, message)
    }
    return [...merged.values()].toSorted((a, b) => a.sendTime - b.sendTime || a.id.localeCompare(b.id))
  })()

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

  const handleReplyNavigate = (messageId: string) => {
    const root = getRootNode()
    const target =
      root.querySelector<HTMLElement>(`#gc-msg-${messageId}`) ??
      root.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`)
    if (!target) return
    target.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'center'
    })
  }
  const scrollChatToBottom = useCallback(() => {
    const root = getRootNode()
    const scrollContainer = root.querySelector<HTMLDivElement>('[data-ghostchat-message-list-scroll="true"]')
    if (!scrollContainer) return
    scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior: 'smooth' })
  }, [])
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

  const handleStartFirstMessage = useCallback(() => {
    const total = CONVERSATION_STARTERS.length
    if (total <= 0) return

    let nextIndex = Math.floor(Math.random() * total)
    if (total > 1 && nextIndex === lastStarterIndexRef.current) {
      nextIndex = (nextIndex + 1) % total
    }
    lastStarterIndexRef.current = nextIndex
    const starter = CONVERSATION_STARTERS[nextIndex]

    if (isGlobalScope) {
      send(
        virtualRoomDomain.command.SendGlobalTextMessageCommand({
          id: nanoid(),
          sendTime: Date.now(),
          body: starter,
          atUsers: []
        })
      )
    } else {
      send(chatRoomDomain.command.SendTextMessageCommand(starter))
    }

    scrollChatToBottom()
    window.requestAnimationFrame(() => {
      scrollChatToBottom()
    })

    const root = getRootNode()
    const input = root.querySelector<HTMLTextAreaElement>('[data-ghostchat-message-input="true"]')
    if (!input) return
    input.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'center'
    })
    input.focus()
    const cursor = input.value?.length ?? 0
    input.setSelectionRange(cursor, cursor)
  }, [chatRoomDomain, isGlobalScope, scrollChatToBottom, send, virtualRoomDomain])

  const handleJoinGlobalLobby = () => {
    send(chatRoomDomain.command.RouteToRoomCommand(GLOBAL_LOBBY_ROOM_ID))
    onTabChange('chat')
  }

  const handleJoinSuggestedRoom = (hostname: string) => {
    const normalizedHostname = normalizeRoomHostname(hostname)
    if (!normalizedHostname) return
    window.open(`https://${normalizedHostname}`, '_blank', 'noopener,noreferrer')
  }

  const focusComposer = () => {
    getRootNode().querySelector<HTMLTextAreaElement>('[data-ghostchat-message-input="true"]')?.focus()
  }

  const changeTabByKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = {
      ArrowRight: activeTab === 'chat' ? 'discover' : 'chat',
      ArrowLeft: activeTab === 'chat' ? 'discover' : 'chat',
      Home: 'chat',
      End: 'discover'
    }[event.key] as MainTab | undefined
    if (!next) return
    event.preventDefault()
    onTabChange(next)
    getRootNode().querySelector<HTMLButtonElement>(`#ghostchat-tab-${next}`)?.focus()
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-1 border-b border-slate-200 bg-white px-2 dark:border-slate-800 dark:bg-slate-900">
        <div role="tablist" aria-label="GhostChat" className="flex min-w-0 gap-1">
          {tabs.map(({ value, label, Icon }) => (
            <Button
              key={value}
              id={`ghostchat-tab-${value}`}
              type="button"
              role="tab"
              aria-selected={activeTab === value}
              aria-controls={`ghostchat-view-${value}`}
              tabIndex={activeTab === value ? 0 : -1}
              variant="ghost"
              className={cn(
                'h-10 shrink rounded-none border-b-2 border-transparent px-2 text-xs text-slate-600 dark:text-slate-300',
                activeTab === value && 'border-sky-700 text-sky-900 dark:border-sky-300 dark:text-sky-200'
              )}
              onKeyDown={changeTabByKey}
              onClick={() => onTabChange(value)}
            >
              <Icon data-icon="inline-start" aria-hidden="true" /> {label}
            </Button>
          ))}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isGlobalScope}
          aria-label="Switch between local and global chat"
          onClick={() => {
            onTabChange('chat')
            handleScopeChange(isGlobalScope ? 'local' : 'global')
          }}
          className="grid h-7 shrink-0 grid-cols-2 items-center rounded-md bg-slate-100 p-0.5 text-[11px] font-medium text-slate-600 focus-visible:outline-2 focus-visible:outline-sky-700 dark:bg-slate-800 dark:text-slate-300 dark:focus-visible:outline-sky-300"
        >
          <span
            className={cn(
              'px-1.5 py-0.5',
              !isGlobalScope && 'rounded bg-white text-sky-900 shadow-xs dark:bg-slate-700 dark:text-sky-100'
            )}
          >
            Local
          </span>
          <span
            className={cn(
              'px-1.5 py-0.5',
              isGlobalScope && 'rounded bg-white text-sky-900 shadow-xs dark:bg-slate-700 dark:text-sky-100'
            )}
          >
            Global
          </span>
        </button>
      </div>
      <section
        id="ghostchat-view-chat"
        role="tabpanel"
        aria-labelledby="ghostchat-tab-chat"
        hidden={activeTab !== 'chat'}
        className="flex min-h-0 flex-1 flex-col"
      >
        {historyStatus && (
          <p role="status" className="shrink-0 px-3 py-1 text-xs text-slate-600 dark:text-slate-300">
            {historyStatus}
          </p>
        )}
        <MessageList key={`history:${isGlobalScope ? 'global' : activeLocalRoomId}`} messageCount={messageList.length}>
          {ENABLE_GHOST_TOWN_CTA && isEmptyRoom && !historyStatus && (
            <GhostTownCtaPanel
              connected={connection === 'peer-ready'}
              waiting={connection === 'joined'}
              isGlobal={isGlobalScope}
              onWrite={focusComposer}
              onSendStarter={handleStartFirstMessage}
              onDiscover={() => {
                setFilter('rooms')
                onTabChange('discover')
                window.requestAnimationFrame(() =>
                  getRootNode().querySelector<HTMLButtonElement>('#ghostchat-tab-discover')?.focus()
                )
              }}
              onJoinGlobal={handleJoinGlobalLobby}
            />
          )}
          {messageList.map((message, index) => {
            if (message.type === MessageType.Normal) {
              const previous = messageList[index - 1]
              const grouped =
                previous?.type === MessageType.Normal &&
                previous.userId === message.userId &&
                previous.username === message.username &&
                (previous.roomScope ?? 'local') === (message.roomScope ?? 'local') &&
                previous.fromInfo?.origin === message.fromInfo?.origin &&
                message.sendTime - previous.sendTime <= MESSAGE_GROUP_GAP_MS

              return (
                <MessageItem
                  key={message.id}
                  data={message}
                  grouped={grouped}
                  like={message.like}
                  hate={message.hate}
                  isOwnMessage={message.userId === userInfo?.id}
                  showSourceInfo={roomScope === 'global' || message.roomScope === 'global'}
                  onLikeChange={
                    roomScope === 'local' && message.roomScope !== 'global'
                      ? () => handleLikeChange(message.id)
                      : undefined
                  }
                  onHateChange={
                    roomScope === 'local' && message.roomScope !== 'global'
                      ? () => handleHateChange(message.id)
                      : undefined
                  }
                  onReply={() => {
                    handleReplyTarget(message)
                    focusComposer()
                  }}
                  onReplyNavigate={handleReplyNavigate}
                  className="motion-safe:duration-200 motion-safe:animate-in motion-safe:fade-in-0"
                />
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
          })}
          <TypingIndicator />
        </MessageList>
        {children}
      </section>
      <section
        id="ghostchat-view-discover"
        role="tabpanel"
        aria-labelledby="ghostchat-tab-discover"
        hidden={activeTab !== 'discover'}
        className="flex min-h-0 flex-1 flex-col"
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
            <p className="px-4 pt-1 text-xs text-slate-600 dark:text-slate-300">
              Sites open in a new tab. Return to this page for your current chat.
            </p>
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
