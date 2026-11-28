import type { CompositionEvent, ClipboardEvent, Ref } from 'react'
import { type ChangeEvent, type KeyboardEvent } from 'react'

import { cn } from '@/utils'
import { Textarea } from '@/components/ui/textarea'
import LoadingIcon from '@/assets/images/loading.svg'

export interface MessageInputProps {
  value?: string
  className?: string
  placeholder?: string
  label?: string
  descriptionId?: string
  maxLength?: number
  preview?: boolean
  autoFocus?: boolean
  disabled?: boolean
  loading?: boolean
  onChange?: (e: ChangeEvent<HTMLTextAreaElement>) => void
  onPaste?: (e: ClipboardEvent<HTMLTextAreaElement>) => void
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void
  onCompositionStart?: (e: CompositionEvent<HTMLTextAreaElement>) => void
  onCompositionEnd?: (e: CompositionEvent<HTMLTextAreaElement>) => void
}

/**
 *  Need @ syntax highlighting? Waiting for textarea to support Highlight API
 *
 * @see https://github.com/w3c/csswg-drafts/issues/4603
 */
const MessageInput = ({
  ref,
  value = '',
  className,
  placeholder = 'Type your message here.',
  label,
  descriptionId,
  maxLength = 500,
  onChange,
  onPaste,
  onKeyDown,
  onCompositionStart,
  onCompositionEnd,
  autoFocus,
  disabled,
  loading
}: MessageInputProps & { ref?: Ref<HTMLTextAreaElement | null> }) => {
  // Match the editor's metrics so the fallback wraps at the same columns.
  const textMetrics =
    'box-border min-h-9 max-h-28 min-w-0 overflow-y-auto whitespace-pre-wrap px-2.5 py-2 text-sm leading-5 [overflow-wrap:anywhere]'

  return (
    <div
      className={cn(
        'relative min-w-0 supports-[not_(field-sizing:content)]:grid supports-[not_(field-sizing:content)]:grid-cols-[minmax(0,1fr)]',
        className
      )}
    >
      {/* Use a hidden grid mirror on browsers without native textarea sizing. */}
      <div
        aria-hidden="true"
        className={cn(
          'invisible col-start-1 row-start-1 hidden supports-[not_(field-sizing:content)]:block after:content-[attr(data-draft)_"_"]',
          textMetrics
        )}
        data-draft={value}
      />
      <Textarea
        aria-label={label}
        aria-describedby={descriptionId}
        ref={ref}
        data-ghostchat-message-input="true"
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        autoFocus={autoFocus}
        maxLength={maxLength}
        rows={1}
        value={value}
        spellCheck={false}
        onCompositionStart={onCompositionStart}
        onCompositionEnd={onCompositionEnd}
        placeholder={placeholder}
        onChange={onChange}
        disabled={disabled || loading}
        className={cn(
          'col-start-1 row-start-1 block h-auto w-auto max-w-full resize-none border-0 bg-transparent text-slate-700 shadow-none focus-visible:ring-0 dark:bg-transparent dark:text-slate-100',
          textMetrics,
          'min-w-full md:text-sm',
          loading && 'disabled:opacity-100'
        )}
      />
      {loading && (
        <div className="absolute inset-0 flex items-center justify-center text-slate-800 after:absolute after:inset-0 after:backdrop-blur-xs dark:text-slate-100">
          <LoadingIcon className="relative z-10 size-6"></LoadingIcon>
        </div>
      )}
    </div>
  )
}

MessageInput.displayName = 'MessageInput'

export default MessageInput
