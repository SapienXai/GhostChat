import { ArrowUpRightIcon, GhostIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface GhostTownProps {
  connected: boolean
  waiting: boolean
  isGlobal: boolean
  onWrite: () => void
  onSendStarter: () => void
  onDiscover: () => void
  onJoinGlobal: () => void
}

export default function GhostTown({
  connected,
  waiting,
  isGlobal,
  onWrite,
  onSendStarter,
  onDiscover,
  onJoinGlobal
}: GhostTownProps) {
  return (
    <section className="mx-auto flex max-w-[28rem] flex-col items-start gap-2 px-3 py-4">
      <GhostIcon className="mb-1 size-6 text-sky-800 dark:text-sky-300" aria-hidden="true" />
      <h2 className="text-base font-semibold tracking-tight">
        {connected ? 'Start the conversation' : waiting ? 'It’s quiet here' : 'Get a message ready'}
      </h2>
      <p className="max-w-[32ch] text-xs leading-relaxed text-slate-600 dark:text-slate-300">
        {connected
          ? 'People are here. Say hello or ask a question.'
          : waiting
            ? 'No peers yet. Write the first message or look for another room.'
            : 'Check the connection status above. You can write while the chat tries to connect.'}
      </p>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          className="h-8 bg-sky-800 text-white hover:bg-sky-900 dark:bg-sky-200 dark:text-slate-950 dark:hover:bg-sky-100"
          onClick={onWrite}
        >
          Write a message
        </Button>
        <Button type="button" size="sm" variant="outline" className="h-8" onClick={onDiscover}>
          Browse rooms
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-1">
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
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="h-7 px-1 text-slate-600 dark:text-slate-300"
          onClick={onSendStarter}
        >
          Send a starter
        </Button>
      </div>
    </section>
  )
}
