import type { FC, ReactNode, UIEvent } from 'react'
import { useLayoutEffect, useRef, useState } from 'react'

export interface MessageListProps {
  children?: ReactNode
  messageCount: number
}
const MessageList: FC<MessageListProps> = ({ children, messageCount }) => {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [followBottom, setFollowBottom] = useState(true)

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget
    const nearBottom = el.scrollHeight - (el.scrollTop + el.clientHeight) <= 96
    setFollowBottom(nearBottom)
  }

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !followBottom) return
    el.scrollTop = el.scrollHeight
  }, [messageCount, followBottom])

  return (
    <div className="mx-3 my-2 h-full min-h-0 overflow-hidden rounded-2xl border border-white/40 bg-white/45 shadow-inner backdrop-blur-xl dark:border-white/8 dark:bg-slate-900/45">
      <div
        ref={scrollRef}
        data-ghostchat-message-list-scroll="true"
        onScroll={handleScroll}
        className="h-full overflow-y-auto overscroll-none pb-3"
      >
        {children}
      </div>
    </div>
  )
}

MessageList.displayName = 'MessageList'

export default MessageList
