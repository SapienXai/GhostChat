import type { ChangeEvent, KeyboardEvent, ClipboardEvent } from 'react'
import { useId, useImperativeHandle, useMemo, useRef, useState, useEffect, useCallback, type FC, type Ref } from 'react'
import { CornerDownLeftIcon, XIcon } from 'lucide-react'
import { useRemeshDomain, useRemeshQuery, useRemeshSend } from 'remesh-react'
import MessageInput from '../../components/message-input'
import EmojiButton from '../../components/emoji-button'
import { Button } from '@/components/ui/button'
import { MESSAGE_MAX_LENGTH, WEB_RTC_MAX_MESSAGE_SIZE } from '@/constants/config'
import ChatRoomDomain from '@/domain/ChatRoom'
import useCursorPosition from '@/hooks/useCursorPosition'
import useShareRef from '@/hooks/useShareRef'
import { Presence } from '@radix-ui/react-presence'
import { Portal } from '@radix-ui/react-portal'
import useTriggerAway from '@/hooks/useTriggerAway'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { VirtuosoHandle } from 'react-virtuoso'
import { Virtuoso } from 'react-virtuoso'
import UserInfoDomain from '@/domain/UserInfo'
import { blobToBase64, cn, compressImage, getRootNode, getTextByteSize, getTextSimilarity } from '@/utils'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { AvatarImage } from '@radix-ui/react-avatar'
import ToastDomain from '@/domain/Toast'
import ImageButton from '../../components/image-button'
import { nanoid } from 'nanoid'
import VirtualRoomDomain from '@/domain/VirtualRoom'

export interface RoomDraft {
  text: string
  mentions: Map<string, Set<[number, number]>>
  images: Map<string, string>
}

export interface ComposerHandle {
  insertStarter: (starter: string) => void
}

const Footer: FC<{ draft: RoomDraft; target: string; ref?: Ref<ComposerHandle> }> = ({ draft, target, ref }) => {
  const send = useRemeshSend()
  const toastDomain = useRemeshDomain(ToastDomain())
  const chatRoomDomain = useRemeshDomain(ChatRoomDomain())
  const virtualRoomDomain = useRemeshDomain(VirtualRoomDomain())
  const [message, setMessage] = useState(draft.text)
  const updateDraft = (text: string) => {
    draft.text = text
    setMessage(text)
  }
  const userInfoDomain = useRemeshDomain(UserInfoDomain())
  const userInfo = useRemeshQuery(userInfoDomain.query.UserInfoQuery())
  const userList = useRemeshQuery(chatRoomDomain.query.UserListQuery())
  const roomScope = useRemeshQuery(chatRoomDomain.query.RoomScopeQuery())
  const chatRoomJoinIsFinished = useRemeshQuery(chatRoomDomain.query.JoinIsFinishedQuery())
  const replyTarget = useRemeshQuery(chatRoomDomain.query.ReplyTargetQuery())

  const characterCountId = useId()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { x, y, selectionStart, selectionEnd, setRef } = useCursorPosition()

  const [autoCompleteListShow, setAutoCompleteListShow] = useState(false)
  const [scrollParentRef, setScrollParentRef] = useState<HTMLDivElement | null>(null)
  const autoCompleteListRef = useRef<HTMLDivElement>(null)
  const { setRef: setAutoCompleteListRef } = useTriggerAway(['click'], () => setAutoCompleteListShow(false))
  const shareAutoCompleteListRef = useShareRef(setAutoCompleteListRef, autoCompleteListRef)
  const isComposing = useRef(false)
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const [inputLoading, setInputLoading] = useState(false)
  const [isTyping, setIsTyping] = useState(false)
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  const shareRef = useShareRef(inputRef, setRef)

  useImperativeHandle(ref, () => ({
    insertStarter(starter) {
      if (inputLoading) return
      const text = draft.text.length ? `${draft.text}\n\n${starter}` : starter
      if (text.length <= MESSAGE_MAX_LENGTH) {
        updateDraft(text)
      } else {
        send(toastDomain.command.WarningCommand('There is not enough space to add a starter. Your draft is unchanged.'))
      }
      window.requestAnimationFrame(() => {
        const input = inputRef.current
        if (!input) return
        input.focus()
        input.setSelectionRange(input.value.length, input.value.length)
      })
    }
  }))

  // Typing detection logic
  const sendTypingStatus = useCallback(
    (typing: boolean) => {
      if (!chatRoomJoinIsFinished) return
      if (typing !== isTyping) {
        setIsTyping(typing)
        send(chatRoomDomain.command.SendTypingMessageCommand(typing))
      }
    },
    [chatRoomJoinIsFinished, isTyping, send, chatRoomDomain]
  )

  const handleTypingStart = useCallback(() => {
    sendTypingStatus(true)

    // Clear existing timeout
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current)
    }

    // Set timeout to stop typing after 3 seconds of inactivity
    typingTimeoutRef.current = setTimeout(() => {
      sendTypingStatus(false)
    }, 3000)
  }, [sendTypingStatus])

  const handleTypingStop = useCallback(() => {
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current)
    }
    sendTypingStatus(false)
  }, [sendTypingStatus])

  // Clean up timeout on unmount
  useEffect(() => {
    return () => {
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current)
      }
    }
  }, [])

  /**
   * When inserting a username using the @ syntax, record the username's position information and the mapping relationship between the position information and userId to distinguish between users with the same name.
   */
  const atUserRecord = useRef(draft.mentions)
  const imageRecord = useRef(draft.images)

  const updateAtUserAtRecord = useMemo(
    () => (message: string, start: number, end: number, offset: number, atUserId?: string) => {
      const positions: [number, number] = [start, end]

      // If the editing position is before the end position of @user, update the editing position.
      // "@user" => "E@user"
      // "@user" => "@useEr"
      // "@user" => "@user @user"
      atUserRecord.current.forEach((item, userId) => {
        const positionList = [...item].map<[number, number]>((item) => {
          const inBefore = Math.min(start, end) <= item[1]
          return inBefore ? [item[0] + offset + (end - start), item[1] + offset + (end - start)] : item
        })
        atUserRecord.current.set(userId, new Set(positionList))
      })

      // Insert a new @user record
      if (atUserId) {
        atUserRecord.current.set(atUserId, atUserRecord.current.get(atUserId)?.add(positions) ?? new Set([positions]))
      }

      // After moving, check if the @user in the message matches the saved position record. If not, it means the @user has been edited, so delete that record.
      // Filter out records where the stored position does not match the actual position.
      atUserRecord.current.forEach((item, userId) => {
        // Pre-calculate the offset after InputCommand
        const positionList = [...item].filter((item) => {
          const username = message.slice(item[0], item[1] + 1)
          return username === `@${userList.find((user) => user.userId === userId)?.username}`
        })
        if (positionList.length) {
          atUserRecord.current.set(userId, new Set(positionList))
        } else {
          atUserRecord.current.delete(userId)
        }
      })
    },
    [userList]
  )

  const [selectedUserIndex, setSelectedUserIndex] = useState(0)
  const [searchNameKeyword, setSearchNameKeyword] = useState('')

  const autoCompleteList = useMemo(() => {
    return userList
      .filter((user) => user.userId !== userInfo?.id)
      .map((item) => ({
        ...item,
        similarity: getTextSimilarity(searchNameKeyword.toLowerCase(), item.username.toLowerCase())
      }))
      .toSorted((a, b) => b.similarity - a.similarity)
  }, [searchNameKeyword, userList, userInfo])

  const selectedUser = autoCompleteList.find((_, index) => index === selectedUserIndex)!
  const replyPreviewBody =
    typeof replyTarget?.body === 'string'
      ? (() => {
          const normalized = replyTarget.body
            .replace(/!\[Image\]\([^)]*\)/g, '[Image]')
            .replace(/\s+/g, ' ')
            .trim()
          return normalized.length > 96 ? `${normalized.slice(0, 96)}...` : normalized
        })()
      : ''

  // Replace the hash URL in ![Image](hash:${hash}) with base64 and update the atUserRecord.
  const transformMessage = (message: string) => {
    let newMessage = message
    const matchList = [...message.matchAll(/!\[Image\]\(hash:([^\s)]+)\)/g)]
    matchList?.forEach((match) => {
      const base64 = imageRecord.current.get(match[1])
      if (base64) {
        const base64Syntax = `![Image](${base64})`
        const hashSyntax = match[0]
        const startIndex = match.index
        const endIndex = startIndex + base64Syntax.length - hashSyntax.length
        newMessage = newMessage.replace(hashSyntax, base64Syntax)
        updateAtUserAtRecord(newMessage, startIndex, endIndex, 0)
      }
    })
    return newMessage
  }

  const handleSend = (allowRelay: boolean) => {
    const currentMessage = inputRef.current?.value ?? message
    if (!`${currentMessage}`.trim()) {
      inputRef.current?.focus()
      return
    }

    // Stop typing when sending message
    handleTypingStop()

    const transformedMessage = transformMessage(currentMessage)
    const atUsers = [...atUserRecord.current]
      .map(([userId, positions]) => {
        const user = userList.find((user) => user.userId === userId)
        return (user ? { ...user, positions: [...positions] } : undefined)!
      })
      .filter(Boolean)

    const newMessage = { body: transformedMessage, atUsers, reply: replyTarget ?? undefined }
    const byteSize = getTextByteSize(JSON.stringify(newMessage))

    if (byteSize > WEB_RTC_MAX_MESSAGE_SIZE - 9_216) {
      return send(toastDomain.command.WarningCommand('Message is too large. Try a smaller image or shorter reply.'))
    }

    const payload = {
      allowRelay,
      body: transformedMessage,
      atUsers,
      reply: replyTarget ?? undefined
    }

    if (roomScope === 'global') {
      send(virtualRoomDomain.command.SendGlobalTextMessageCommand({ ...payload, id: nanoid(), sendTime: Date.now() }))
    } else {
      send(chatRoomDomain.command.SendTextMessageCommand(payload))
    }

    updateDraft('')
    draft.mentions.clear()
    draft.images.clear()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return
    if (autoCompleteListShow && autoCompleteList.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const length = autoCompleteList.length
        const prevIndex = selectedUserIndex

        if (e.key === 'ArrowDown') {
          const index = (prevIndex + 1) % length
          setSelectedUserIndex(index)
          virtuosoRef.current?.scrollIntoView({ index })
          e.preventDefault()
        }
        if (e.key === 'ArrowUp') {
          const index = (prevIndex - 1 + length) % length
          setSelectedUserIndex(index)
          virtuosoRef.current?.scrollIntoView({ index })
          e.preventDefault()
        }
      }

      if (['Escape', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          const isDeleteAt = message.at(selectionStart - 1) === '@'
          setAutoCompleteListShow(!isDeleteAt)
        } else {
          setAutoCompleteListShow(false)
        }
        setSelectedUserIndex(0)
      }
    }

    if (e.key === 'Enter' && !(e.shiftKey || e.ctrlKey || e.altKey || e.metaKey)) {
      if (isComposing.current) return

      if (autoCompleteListShow && autoCompleteList.length) {
        handleInjectAtSyntax(selectedUser.username)
      } else {
        handleSend(e.nativeEvent.isTrusted)
      }
      e.preventDefault()
    }
  }

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const currentMessage = e.target.value

    // Trigger typing detection when user types
    if (currentMessage.trim()) {
      handleTypingStart()
    } else {
      handleTypingStop()
    }

    if (autoCompleteListShow) {
      const target = e.target as HTMLTextAreaElement
      if (target.value) {
        const atIndex = target.value.lastIndexOf('@', selectionEnd - 1)
        if (atIndex !== -1) {
          const keyword = target.value.slice(atIndex + 1, selectionEnd)
          setSearchNameKeyword(keyword)
          setSelectedUserIndex(0)
          virtuosoRef.current?.scrollIntoView({ index: 0 })
        }
      } else {
        setAutoCompleteListShow(false)
      }
    }

    const event = e.nativeEvent as InputEvent

    if (event.data === '@' && autoCompleteList.length) {
      setAutoCompleteListShow(true)
    }

    // Pre-calculate the offset after InputCommand
    const start = selectionStart
    const end = selectionStart + currentMessage.length - message.length

    updateAtUserAtRecord(currentMessage, start, end, 0)

    updateDraft(currentMessage)
  }

  const handlePaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const file = e.nativeEvent.clipboardData?.files[0]
    if (['image/png', 'image/jpeg', 'image/webp'].includes(file?.type ?? '')) {
      handleInjectImage(file!)
    }
  }

  const handleInjectEmoji = (emoji: string) => {
    const newMessage = `${message.slice(0, selectionEnd)}${emoji}${message.slice(selectionEnd)}`

    // Pre-calculate the offset after InputCommand
    const start = selectionStart
    const end = selectionEnd + newMessage.length - message.length

    updateAtUserAtRecord(newMessage, start, end, 0)

    updateDraft(newMessage)

    requestIdleCallback(() => {
      inputRef.current?.setSelectionRange(end, end)
      inputRef.current?.focus()
    })
  }

  const handleInjectImage = async (file: File) => {
    try {
      setInputLoading(true)

      const blob = await compressImage({
        input: file,
        targetSize: 30 * 1024,
        outputType: file.size > 30 * 1024 ? 'image/webp' : undefined
      })

      const base64 = await blobToBase64(blob)
      const hash = nanoid()
      const newMessage = `${message.slice(0, selectionEnd)}![Image](hash:${hash})${message.slice(selectionEnd)}`

      const start = selectionStart
      const end = selectionEnd + newMessage.length - message.length

      updateAtUserAtRecord(newMessage, start, end, 0)
      updateDraft(newMessage)

      imageRecord.current.set(hash, base64)

      requestIdleCallback(() => {
        inputRef.current?.setSelectionRange(end, end)
        inputRef.current?.focus()
      })
    } catch (error) {
      send(toastDomain.command.ErrorCommand((error as Error).message))
    } finally {
      setInputLoading(false)
    }
  }

  const handleInjectAtSyntax = (username: string) => {
    const atIndex = message.lastIndexOf('@', selectionEnd - 1)
    // Determine if there is a space before @
    const hasBeforeSpace = message.slice(atIndex - 1, atIndex) === ' '
    const hasAfterSpace = message.slice(selectionEnd, selectionEnd + 1) === ' '

    const atText = `${hasBeforeSpace ? '' : ' '}@${username}${hasAfterSpace ? '' : ' '}`
    const newMessage = message.slice(0, atIndex) + `${atText}` + message.slice(selectionEnd)

    setAutoCompleteListShow(false)

    // Pre-calculate the offset after InputCommand
    const start = atIndex
    const end = selectionStart + newMessage.length - message.length

    const atUserPosition: [number, number] = [start + (hasBeforeSpace ? 0 : +1), end - 1 + (hasAfterSpace ? 0 : -1)]

    // Calculate the difference after replacing @text with @user
    const offset = newMessage.length - message.length - (atUserPosition[1] - atUserPosition[0])

    updateAtUserAtRecord(newMessage, ...atUserPosition, offset, selectedUser.userId)

    updateDraft(newMessage)
    requestIdleCallback(() => {
      inputRef.current!.setSelectionRange(end, end)
      inputRef.current!.focus()
    })
  }

  const root = getRootNode()

  return (
    <div className="relative shrink-0 border-t border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-1 flex items-center justify-between gap-2 px-1">
        <p title={target} className="min-w-0 truncate text-[11px] text-slate-600 dark:text-slate-300">
          To <span className="font-medium text-slate-900 dark:text-slate-100">{target}</span>
        </p>
        <span
          id={characterCountId}
          className={cn(
            'shrink-0 text-[11px] tabular-nums text-slate-600 dark:text-slate-300',
            message.length < MESSAGE_MAX_LENGTH * 0.8 && 'sr-only'
          )}
        >
          {message.length}/{MESSAGE_MAX_LENGTH}
        </span>
      </div>
      <Presence present={autoCompleteListShow}>
        <Portal
          container={root}
          ref={shareAutoCompleteListRef}
          className="fixed z-infinity w-36 -translate-y-full overflow-hidden rounded-lg border border-white/45 bg-white/80 text-popover-foreground shadow-md backdrop-blur-xl duration-300 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 dark:border-white/10 dark:bg-slate-900/85"
          style={{ left: `min(${x}px, 100vw - 160px)`, top: `${y}px` }}
        >
          <ScrollArea className="max-h-[204px] min-h-9 p-1" ref={setScrollParentRef}>
            <Virtuoso
              ref={virtuosoRef}
              data={autoCompleteList}
              defaultItemHeight={28}
              context={{ currentItemIndex: selectedUserIndex }}
              customScrollParent={scrollParentRef!}
              itemContent={(index, user) => (
                <div
                  key={user.userId}
                  onClick={() => handleInjectAtSyntax(user.username)}
                  onMouseEnter={() => setSelectedUserIndex(index)}
                  className={cn(
                    'flex cursor-pointer select-none items-center gap-x-2 rounded-md px-2 py-1.5 outline-none',
                    {
                      'bg-accent text-accent-foreground': index === selectedUserIndex
                    }
                  )}
                >
                  <Avatar className="size-4 shrink-0">
                    <AvatarImage className="size-full" src={user.userAvatar} alt="avatar" />
                    <AvatarFallback>{user.username.at(0)}</AvatarFallback>
                  </Avatar>
                  <div className="flex-1 truncate text-xs text-slate-500 dark:text-slate-50">{user.username}</div>
                </div>
              )}
            ></Virtuoso>
          </ScrollArea>
        </Portal>
      </Presence>
      {replyTarget && (
        <div className="mb-2 flex w-full min-w-0 max-w-full items-start gap-x-2 overflow-hidden rounded-xl border border-white/45 bg-white/75 px-3 py-2 text-xs text-slate-700 shadow-sm backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/70 dark:text-slate-100">
          <div className="w-0 min-w-0 flex-1 overflow-hidden">
            <div className="max-w-full truncate font-semibold">Replying to {replyTarget.username || 'Unknown'}</div>
            <div className="max-w-full truncate text-slate-600 dark:text-slate-300">{replyPreviewBody}</div>
          </div>
          <Button
            size="icon"
            variant="ghost"
            className="size-6 shrink-0 rounded-md text-slate-500 hover:bg-black/5 hover:text-slate-700 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-slate-100"
            aria-label="Cancel reply"
            onClick={() => send(chatRoomDomain.command.ClearReplyTargetCommand())}
          >
            <XIcon size={14} />
          </Button>
        </div>
      )}
      <div className="flex items-end gap-0.5 rounded-xl border border-slate-200 bg-slate-50 p-1 focus-within:border-sky-600 dark:border-slate-700 dark:bg-slate-950 dark:focus-within:border-sky-400">
        <MessageInput
          ref={shareRef}
          className="flex-1"
          descriptionId={characterCountId}
          value={message}
          placeholder="Write a message…"
          label={`Message to ${target}`}
          onChange={handleChange}
          loading={inputLoading}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            isComposing.current = true
          }}
          onCompositionEnd={() => {
            isComposing.current = false
          }}
          maxLength={MESSAGE_MAX_LENGTH}
        />
        <EmojiButton onSelect={handleInjectEmoji} />
        <ImageButton disabled={inputLoading} onSelect={handleInjectImage} />
        <Button
          type="button"
          className="h-9 rounded-lg bg-sky-800 text-xs text-white hover:bg-sky-900 dark:bg-sky-200 dark:text-slate-950 dark:hover:bg-sky-100"
          size="sm"
          onClick={(event) => handleSend(event.nativeEvent.isTrusted)}
        >
          Send
          <CornerDownLeftIcon className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}

Footer.displayName = 'Footer'

export default Footer
