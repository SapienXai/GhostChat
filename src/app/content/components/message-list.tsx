import type { ReactNode, Ref, UIEvent } from 'react'
import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDownIcon } from 'lucide-react'
import { Virtuoso, type StateSnapshot, type VirtuosoHandle } from 'react-virtuoso'
import type { Message } from '@/domain/MessageList'
import { Button } from '@/components/ui/button'

const WINDOW_THRESHOLD = 200
const BOTTOM_THRESHOLD = 72
const scrollClass =
  'h-full overflow-x-hidden overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-700 dark:focus-visible:outline-sky-300'
const scrollProps = {
  'data-ghostchat-message-list-scroll': 'true',
  role: 'region',
  'aria-label': 'Chat history',
  tabIndex: 0
}

export interface MessageListHandle {
  goToMessage(index: number): void
  rememberPosition(): void
}

interface MessageListProps<T extends Message> {
  messages: readonly T[]
  renderMessage: (message: T, index: number) => ReactNode
  room?: string
  positions?: Map<string, TimelinePosition>
  empty?: ReactNode
  footer?: ReactNode
  ref?: Ref<MessageListHandle>
}

export interface TimelinePosition {
  anchor?: VisibleAnchor
  following: boolean
  lastSeen?: string
  firstId?: string
  snapshot?: StateSnapshot
}

interface VisibleAnchor {
  id: string
  offset: number
}

function readVisibleAnchor(scroller: HTMLElement): VisibleAnchor | undefined {
  const top = scroller.getBoundingClientRect().top
  const rows = scroller.querySelectorAll<HTMLElement>('[data-message-id]')
  let first = 0
  let end = rows.length
  while (first < end) {
    const middle = (first + end) >>> 1
    if (rows[middle]!.getBoundingClientRect().bottom <= top) first = middle + 1
    else end = middle
  }
  const row = rows[first]
  return row?.dataset.messageId
    ? { id: row.dataset.messageId, offset: top - row.getBoundingClientRect().top }
    : undefined
}

const WindowFooter = ({ context }: { context?: ReactNode }) => <div className="px-2 pb-3">{context}</div>
const windowComponents = { Footer: WindowFooter }

export default function MessageList<T extends Message>({
  messages,
  renderMessage,
  room,
  positions,
  empty,
  footer,
  ref
}: MessageListProps<T>) {
  const initialPosition = useRef(room ? positions?.get(room) : undefined)
  const scrollRef = useRef<HTMLElement | null>(null)
  const virtualRef = useRef<VirtuosoHandle>(null)
  const visibleAnchor = useRef(initialPosition.current?.anchor)
  const lastFocused = useRef<HTMLElement>(null)
  const followingIntent = useRef(initialPosition.current?.following ?? true)
  const [followBottom, setFollowBottom] = useState(followingIntent.current)
  const approachingTail = useRef(messages.length > WINDOW_THRESHOLD && followingIntent.current)
  const lastSeen = useRef(initialPosition.current?.lastSeen)
  if (followBottom) lastSeen.current = messages.at(-1)?.id
  const seenIndex = messages.findIndex((message) => message.id === lastSeen.current)
  const unread = !followBottom && seenIndex >= 0 ? messages.length - seenIndex - 1 : 0

  const remember = (element: HTMLElement, following: boolean) => {
    followingIntent.current = following
    visibleAnchor.current = following ? undefined : readVisibleAnchor(element)
    if (room && positions) {
      if (!positions.has(room) && positions.size >= 32) positions.delete(positions.keys().next().value!)
      positions.set(room, { anchor: visibleAnchor.current, following, lastSeen: lastSeen.current })
    }
  }
  const windowed = messages.length > WINDOW_THRESHOLD
  const [start, setStart] = useState({ messages, index: 1_000_000 })

  // Virtuoso maintains its anchor on prepends when its first item index moves with the data.
  if (windowed && start.messages !== messages) {
    const previousFirst = start.messages[0]?.id
    const nextFirst = messages[0]?.id
    const prepended = previousFirst === nextFirst ? 0 : messages.findIndex(({ id }) => id === previousFirst)
    const trimmed = prepended === -1 ? start.messages.findIndex(({ id }) => id === nextFirst) : 0
    setStart({ messages, index: Math.max(1, start.index - Math.max(0, prepended) + Math.max(0, trimmed)) })
  }

  const goToMessage = (index: number) => {
    const message = messages[index]
    if (!message) return
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    if (windowed) {
      approachingTail.current = false
      // A reply jump is an explicit departure from following the tail. Virtuoso's
      // at-bottom notification can arrive after the next message has already arrived.
      followingIntent.current = false
      setFollowBottom(false)
      virtualRef.current?.scrollToIndex({ index, align: 'center', behavior: 'auto' })
      return
    }
    scrollRef.current
      ?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(message.id)}"]`)
      ?.scrollIntoView({ behavior, block: 'center' })
  }

  const rememberPosition = () => {
    const scroller = scrollRef.current
    if (!scroller) return
    const following =
      approachingTail.current || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= BOTTOM_THRESHOLD
    remember(scroller, following)
    if (!following && room && positions) {
      const saved = positions.get(room)
      virtualRef.current?.getState((snapshot) => {
        if (saved && positions.get(room) === saved)
          positions.set(room, { ...saved, firstId: messages[0]?.id, snapshot })
      })
    }
  }

  useImperativeHandle(ref, () => ({ goToMessage, rememberPosition }))

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget
    const following = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD
    if (!following && approachingTail.current) return
    approachingTail.current = false
    setFollowBottom(following)
    remember(el, following)
  }

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && followBottom && !windowed) el.scrollTop = el.scrollHeight
  }, [messages.length, followBottom, windowed])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !followBottom) return
    const observer = new ResizeObserver(() => {
      if (!followingIntent.current) return
      if (windowed) virtualRef.current?.autoscrollToBottom()
      else el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [followBottom, windowed])

  useLayoutEffect(() => {
    const scroller = scrollRef.current
    const anchor = initialPosition.current?.anchor
    if (windowed || !scroller || !anchor || !messages.length) return
    const row = scroller.querySelector(`[data-message-id="${CSS.escape(anchor.id)}"]`)
    if (row)
      scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + anchor.offset
    initialPosition.current = undefined
  }, [messages.length, windowed])

  const jumpToLatest = () => {
    const scroller = scrollRef.current
    if (!scroller) return
    scroller.focus({ preventScroll: true })
    approachingTail.current = true
    lastSeen.current = messages.at(-1)?.id
    remember(scroller, true)
    setFollowBottom(true)
    if (windowed) virtualRef.current?.scrollToIndex({ index: 'LAST', align: 'end' })
  }

  const acceptUserScroll = () => {
    approachingTail.current = false
  }

  const restore = initialPosition.current?.firstId === messages[0]?.id ? initialPosition.current?.snapshot : undefined
  const anchorIndex = windowed && !followBottom ? messages.findIndex(({ id }) => id === visibleAnchor.current?.id) : -1

  return (
    <div
      className="relative min-h-0 flex-1"
      onWheelCapture={acceptUserScroll}
      onPointerDownCapture={acceptUserScroll}
      onTouchMoveCapture={acceptUserScroll}
      onKeyDownCapture={(event) => {
        if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
          acceptUserScroll()
        }
      }}
      onScrollCapture={(event) => {
        const el = event.target
        if (windowed && el instanceof HTMLElement && el === scrollRef.current) {
          const following = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD
          if (!following && approachingTail.current) return
          approachingTail.current = false
          setFollowBottom(following)
          remember(el, following)
        }
      }}
      onFocusCapture={(event) => {
        if (event.target instanceof HTMLElement) lastFocused.current = event.target
      }}
    >
      {windowed ? (
        <Virtuoso<T, ReactNode>
          {...scrollProps}
          ref={virtualRef}
          context={footer}
          components={windowComponents}
          className={scrollClass}
          data={messages}
          firstItemIndex={start.index}
          restoreStateFrom={restore}
          initialTopMostItemIndex={
            restore
              ? undefined
              : anchorIndex === -1
                ? { index: 'LAST', align: 'end' }
                : { index: anchorIndex, align: 'start', offset: visibleAnchor.current?.offset }
          }
          computeItemKey={(_index, message) => message.id}
          itemContent={(index, message) => (
            <div className="flow-root px-2">{renderMessage(message, index - start.index)}</div>
          )}
          scrollerRef={(node) => {
            scrollRef.current = node instanceof HTMLElement ? node : null
          }}
          atBottomThreshold={BOTTOM_THRESHOLD}
          followOutput={(atBottom) => (atBottom && followingIntent.current ? 'auto' : false)}
          defaultItemHeight={48}
          increaseViewportBy={180}
          itemsRendered={() => {
            const previous = lastFocused.current
            if (!previous || previous.isConnected) return
            lastFocused.current = null
            const scroller = scrollRef.current
            const root = scroller?.getRootNode() as Document | ShadowRoot | undefined
            if (!root?.activeElement) scroller?.focus({ preventScroll: true })
          }}
        />
      ) : (
        <div
          {...scrollProps}
          ref={(el) => {
            scrollRef.current = el
          }}
          onScroll={handleScroll}
          className={`${scrollClass} px-2 pt-2 pb-3`}
        >
          {empty}
          {messages.map((message, index) => renderMessage(message, index))}
          {footer}
        </div>
      )}
      {!followBottom && (
        <Button
          type="button"
          onClick={jumpToLatest}
          aria-label="Latest messages"
          size="xs"
          variant="outline"
          className="gc-surface absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full shadow-sm"
        >
          <ArrowDownIcon data-icon="inline-start" aria-hidden="true" />{' '}
          {unread > 0 ? `${unread} new · Latest messages` : 'Latest messages'}
        </Button>
      )}
    </div>
  )
}
