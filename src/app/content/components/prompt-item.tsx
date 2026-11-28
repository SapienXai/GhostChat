import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import type { PromptMessage } from '@/domain/MessageList'
import { cn } from '@/utils'
import { AvatarImage } from '@radix-ui/react-avatar'
import type { FC } from 'react'

export interface PromptItemProps {
  data: PromptMessage
  className?: string
}

const PromptItem: FC<PromptItemProps> = ({ data, className }) => {
  const displayName = typeof data.username === 'string' && data.username.trim().length > 0 ? data.username : 'Unknown'
  return (
    <div className={cn('flex justify-center px-3 py-1', className)}>
      <Badge
        variant="secondary"
        className="max-w-full gap-x-1.5 whitespace-normal rounded-md bg-transparent px-2 py-1 text-[11px] font-normal text-slate-600 dark:text-slate-300"
      >
        <Avatar className="size-4 shrink-0">
          <AvatarImage src={data.userAvatar} className="size-full" alt="avatar" />
          <AvatarFallback>{displayName.at(0) ?? '?'}</AvatarFallback>
        </Avatar>
        <span className="min-w-0 break-words">{data.body}</span>
      </Badge>
    </div>
  )
}

PromptItem.displayName = 'PromptItem'

export default PromptItem
