import { ArrowUpRightIcon, GhostIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { RoomStatus } from '@/domain/impls/RoomTransport'

interface GhostTownProps {
  connection: RoomStatus
  isGlobal: boolean
  onWrite: () => void
  onUseStarter: () => void
  onDiscover: () => void
  onJoinGlobal: () => void
}

export default function GhostTown({
  connection,
  isGlobal,
  onWrite,
  onUseStarter,
  onDiscover,
  onJoinGlobal
}: GhostTownProps) {
  const waiting = connection === 'joined'
  const connected = connection === 'peer-ready'
  const unavailable = connection === 'offline' || connection === 'failed'
  const title = waiting
    ? 'It’s quiet here'
    : connected
      ? 'Start the conversation'
      : unavailable
        ? 'Chat connection unavailable'
        : 'Getting the room ready'
  const description = waiting
    ? 'No peers are ready in this room. Explore other rooms or start a draft here.'
    : connected
      ? 'People are here. Say hello or ask a question.'
      : unavailable
        ? 'You can still draft here. If the connection stays unavailable, copy your draft before reloading.'
        : 'You can start a draft while GhostChat connects.'

  return (
    <section className="mx-auto flex max-w-[28rem] flex-col items-start gap-2 px-3 py-4">
      <GhostIcon className="mb-1 size-6 text-sky-800 dark:text-sky-300" aria-hidden="true" />
      <h2 className="text-base font-semibold tracking-tight">{title}</h2>
      <p className="max-w-[34ch] text-xs leading-relaxed text-slate-600 dark:text-slate-300">{description}</p>
      <Button
        type="button"
        size="sm"
        className="mt-1 h-8 bg-sky-800 text-white hover:bg-sky-900 dark:bg-sky-200 dark:text-slate-950 dark:hover:bg-sky-100"
        onClick={waiting ? onDiscover : onWrite}
      >
        {waiting ? 'Discover rooms' : connected ? 'Write a message' : 'Write a draft'}
      </Button>
      <div className="flex flex-wrap items-center gap-x-1">
        {waiting && (
          <Button type="button" size="xs" variant="ghost" className="h-7 px-1" onClick={onWrite}>
            Write a message
          </Button>
        )}
        {(waiting || connected) && (
          <Button type="button" size="xs" variant="ghost" className="h-7 px-1" onClick={onUseStarter}>
            Use a conversation starter
          </Button>
        )}
        {!waiting && (
          <Button type="button" size="xs" variant="ghost" className="h-7 px-1" onClick={onDiscover}>
            Discover rooms
          </Button>
        )}
        {!isGlobal && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-7 px-1 text-sky-800 dark:text-sky-300"
            onClick={onJoinGlobal}
          >
            Join Global lobby <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
          </Button>
        )}
      </div>
    </section>
  )
}
