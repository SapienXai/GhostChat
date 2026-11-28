import type { FC, ReactNode, UIEvent } from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowDownIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

export interface MessageListProps {
  children?: ReactNode
  messageCount: number
}

const MessageList: FC<MessageListProps> = ({ children, messageCount }) => {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [followBottom, setFollowBottom] = useState(true)

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget
    setFollowBottom(el.scrollHeight - (el.scrollTop + el.clientHeight) <= 72)
  }

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && followBottom) el.scrollTop = el.scrollHeight
  }, [messageCount, followBottom])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !followBottom) return
    const observer = new ResizeObserver(() => {
      el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [followBottom])

  const jumpToLatest = () => {
    scrollRef.current?.focus({ preventScroll: true })
    setFollowBottom(true)
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        data-ghostchat-message-list-scroll="true"
        role="region"
        aria-label="Chat history"
        tabIndex={0}
        onScroll={handleScroll}
        className="h-full overflow-x-hidden overflow-y-auto overscroll-contain px-2 pb-3 pt-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-700 dark:focus-visible:outline-sky-300"
      >
        {children}
      </div>
      {!followBottom && (
        <Button
          type="button"
          onClick={jumpToLatest}
          size="xs"
          variant="outline"
          className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-white shadow-sm dark:bg-slate-900"
        >
          <ArrowDownIcon data-icon="inline-start" aria-hidden="true" /> Latest messages
        </Button>
      )}
    </div>
  )
}

MessageList.displayName = 'MessageList'
export default MessageList
