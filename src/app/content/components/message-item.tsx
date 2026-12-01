import { sharedSiteInfo } from '@/utils/sharedSiteInfo'
import { useId, useRef, type FC } from 'react'
import {
  BanIcon,
  CornerUpLeftIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  VolumeXIcon
} from 'lucide-react'
import LikeButton from './like-button'
import FormatDate from './format-date'
import { deliveryLabel, MessageDelivery } from './message-delivery'
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { ActionMenu, ActionMenuCheckboxItem, ActionMenuContent, ActionMenuItem, ActionMenuTrigger } from './action-menu'

import { Markdown } from '@/components/markdown'
import { type NormalMessage } from '@/domain/MessageList'
import { cn } from '@/utils'

export interface MessageItemProps {
  data: NormalMessage
  index?: number
  like: boolean
  hate: boolean
  isOwnMessage?: boolean
  grouped?: boolean
  showSourceInfo?: boolean
  onLikeChange?: (checked: boolean) => void
  onHateChange?: (checked: boolean) => void
  onReply?: (message: NormalMessage) => void
  onReplyNavigate?: (messageId: string) => void
  plainText?: boolean
  onMuteAuthor?: () => void
  onBlockAuthor?: () => void
  className?: string
}

const MessageItem: FC<MessageItemProps> = (props) => {
  const displayName =
    typeof props.data.username === 'string' && props.data.username.trim().length > 0 ? props.data.username : 'Unknown'
  const avatarFallback = displayName.at(0) ?? '?'
  const author = props.isOwnMessage ? 'You' : displayName
  const canReact = Boolean(props.onLikeChange && props.onHateChange)
  const canReply = Boolean(props.onReply)
  const likes = Array.isArray(props.data.likeUsers) ? props.data.likeUsers.length : 0
  const dislikes = Array.isArray(props.data.hateUsers) ? props.data.hateUsers.length : 0
  const replySelected = useRef(false)
  const deliveryDetail = useId()
  const delivery = props.isOwnMessage ? props.data.delivery : undefined
  const compactDelivery = delivery === 'acknowledged' || delivery === 'sending'

  let content = typeof props.data.body === 'string' ? props.data.body : ''
  const { hostname: sourceHostname, href: sourceHref } = sharedSiteInfo(
    props.data.fromInfo?.origin ?? props.data.fromInfo?.href
  )
  const showSourceInfo = Boolean(!props.grouped && props.showSourceInfo && sourceHostname && sourceHref)
  const replyBody =
    typeof props.data.reply?.body === 'string' ? props.data.reply.body.replace(/\s+/g, ' ').trim() : undefined
  const hasReply = Boolean(props.data.reply?.id && replyBody)

  // Check if the field exists, compatible with old data
  if (Array.isArray(props.data.atUsers)) {
    const atUserPositions = props.data.atUsers.flatMap((user) =>
      (Array.isArray(user.positions) ? user.positions : []).map((position) => ({
        username: user.username,
        userId: user.userId,
        position
      }))
    )

    // Replace from back to front according to position to avoid affecting previous indices
    atUserPositions
      .sort((a, b) => b.position[0] - a.position[0])
      .forEach(({ position, username }) => {
        const [start, end] = position
        content = `${content.slice(0, start)} **@${username}** ${content.slice(end + 1)}`
      })
  }

  return (
    <div
      id={`gc-msg-${props.data.id}`}
      data-index={props.index}
      data-message-id={props.data.id}
      data-message-group-start={!props.grouped}
      className={cn(
        'mx-1 flex',
        props.index === 0 ? 'mt-0' : props.grouped ? 'mt-1' : 'mt-3',
        props.isOwnMessage ? 'justify-end' : 'justify-start',
        props.className
      )}
    >
      <div className={cn('flex min-w-0 max-w-[96%] items-start gap-2', props.isOwnMessage && 'flex-row-reverse')}>
        {props.grouped ? (
          <div aria-hidden="true" className="w-7 shrink-0" />
        ) : (
          <Avatar aria-hidden="true" className="size-7 shrink-0 border border-slate-200 dark:border-slate-700">
            <AvatarImage src={props.data.userAvatar} className="size-full" alt="" />
            <AvatarFallback>{avatarFallback}</AvatarFallback>
          </Avatar>
        )}
        <div className={cn('flex min-w-0 flex-col items-start', props.isOwnMessage && 'items-end')}>
          {!props.grouped && (
            <div
              className={cn(
                'mb-1.5 flex min-w-0 max-w-full items-baseline gap-2 px-1',
                props.isOwnMessage && 'flex-row-reverse'
              )}
            >
              <span className="truncate text-xs leading-4 font-semibold text-slate-700 dark:text-slate-100">
                {author}
              </span>
              <FormatDate
                className="shrink-0 text-[11px] text-slate-500 dark:text-slate-300"
                date={props.data.sendTime}
              />
            </div>
          )}
          {showSourceInfo && (
            <div className="mb-1.5 flex min-w-0 max-w-full items-center gap-1 px-1 text-[11px] text-slate-600 dark:text-slate-300">
              <span>from</span>
              <a
                href={sourceHref}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex min-w-0 items-center gap-1 hover:underline"
              >
                <span className="truncate">{sourceHostname}</span>
                <ExternalLinkIcon size={10} aria-hidden="true" className="shrink-0" />
              </a>
            </div>
          )}
          <div className={cn('flex min-w-0 max-w-full items-start gap-1', props.isOwnMessage && 'flex-row-reverse')}>
            <div
              className={cn(
                'box-border min-w-0 overflow-hidden rounded-xl border px-2.5 py-1.5',
                props.isOwnMessage
                  ? 'rounded-br-sm border-sky-200 bg-sky-50 text-slate-900 dark:border-sky-900 dark:bg-sky-950 dark:text-slate-50'
                  : 'rounded-bl-sm border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-50',
                props.grouped && (props.isOwnMessage ? 'rounded-tr-sm' : 'rounded-tl-sm')
              )}
            >
              {hasReply && (
                <button
                  type="button"
                  onClick={() => props.data.reply?.id && props.onReplyNavigate?.(props.data.reply.id)}
                  aria-disabled={!props.onReplyNavigate}
                  className={cn(
                    'mt-1 w-full rounded-md border-l-2 px-2 py-1 text-left text-xs',
                    props.isOwnMessage
                      ? 'border-slate-400/80 bg-slate-200/70 dark:border-slate-300/50 dark:bg-slate-600/40'
                      : 'border-slate-300/90 bg-white/75 dark:border-slate-500/50 dark:bg-slate-700/40',
                    props.onReplyNavigate
                      ? 'cursor-pointer transition-colors hover:bg-white/90 dark:hover:bg-slate-700/65'
                      : 'cursor-default'
                  )}
                >
                  <div className="truncate font-semibold text-slate-700 dark:text-slate-100">
                    {typeof props.data.reply?.username === 'string' && props.data.reply.username.trim().length > 0
                      ? props.data.reply.username
                      : 'Unknown'}
                    {!props.onReplyNavigate && <span className="font-normal"> · Original unavailable</span>}
                  </div>
                  <div className="truncate text-slate-600 dark:text-slate-300">{replyBody}</div>
                </button>
              )}
              <div className="flex min-w-0 gap-1.5">
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  {props.plainText ? (
                    <p dir="auto" className="whitespace-pre-wrap text-sm">
                      {content}
                    </p>
                  ) : (
                    <Markdown>{content}</Markdown>
                  )}
                </div>
                {compactDelivery && <MessageDelivery state={delivery} />}
              </div>
              {delivery && !compactDelivery && <MessageDelivery state={delivery} />}
            </div>
            {(canReact || canReply || props.onMuteAuthor || props.onBlockAuthor) && (
              <ActionMenu>
                <ActionMenuTrigger asChild>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={
                      props.isOwnMessage ? 'Actions for your message' : `Actions for message from ${displayName}`
                    }
                    data-ghostchat-message-actions
                    className="size-8 rounded-lg text-slate-500 dark:text-slate-300"
                  >
                    <EllipsisIcon aria-hidden="true" />
                  </Button>
                </ActionMenuTrigger>
                <ActionMenuContent
                  align={props.isOwnMessage ? 'start' : 'end'}
                  aria-describedby={delivery ? deliveryDetail : undefined}
                  onCloseAutoFocus={(event) => {
                    if (!replySelected.current) return
                    replySelected.current = false
                    event.preventDefault()
                    props.onReply?.(props.data)
                  }}
                >
                  {props.onMuteAuthor && (
                    <ActionMenuItem onSelect={props.onMuteAuthor}>
                      <VolumeXIcon aria-hidden="true" />
                      Mute identity
                    </ActionMenuItem>
                  )}
                  {props.onBlockAuthor && (
                    <ActionMenuItem onSelect={props.onBlockAuthor}>
                      <BanIcon aria-hidden="true" />
                      Block identity
                    </ActionMenuItem>
                  )}
                  {canReply && (
                    <ActionMenuItem
                      onSelect={() => {
                        replySelected.current = true
                      }}
                    >
                      <CornerUpLeftIcon aria-hidden="true" />
                      Reply
                    </ActionMenuItem>
                  )}
                  {canReact && (
                    <>
                      <ActionMenuCheckboxItem checked={props.like} onCheckedChange={props.onLikeChange}>
                        <ThumbsUpIcon aria-hidden="true" />
                        Like
                      </ActionMenuCheckboxItem>
                      <ActionMenuCheckboxItem checked={props.hate} onCheckedChange={props.onHateChange}>
                        <ThumbsDownIcon aria-hidden="true" />
                        Dislike
                      </ActionMenuCheckboxItem>
                    </>
                  )}
                  {delivery && (
                    <p
                      id={deliveryDetail}
                      role="presentation"
                      className="max-w-48 border-t border-slate-200 px-2 py-1.5 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300"
                    >
                      {deliveryLabel[delivery]}
                    </p>
                  )}
                </ActionMenuContent>
              </ActionMenu>
            )}
          </div>
          {canReact && (likes > 0 || dislikes > 0) && (
            <div className="mt-1 flex items-center gap-1">
              {likes > 0 && (
                <LikeButton label="Like" checked={props.like} onChange={props.onLikeChange} count={likes}>
                  <LikeButton.Icon>
                    <ThumbsUpIcon size={14} aria-hidden="true" />
                  </LikeButton.Icon>
                </LikeButton>
              )}
              {dislikes > 0 && (
                <LikeButton label="Dislike" checked={props.hate} onChange={props.onHateChange} count={dislikes}>
                  <LikeButton.Icon>
                    <ThumbsDownIcon size={14} aria-hidden="true" />
                  </LikeButton.Icon>
                </LikeButton>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

MessageItem.displayName = 'MessageItem'

export default MessageItem
