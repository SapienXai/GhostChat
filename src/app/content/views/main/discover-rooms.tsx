import { ArrowUpRightIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { normalizeRoomHostname } from '@/utils/roomRouting'
import { type ActiveRoom } from './active-rooms'
import { type SuggestedRoomWithSignal } from './suggested-room-signals'
import { buildSuggestedRoomProjectSnapshot } from './suggested-room-project-snapshot'

interface DiscoverRoomsProps {
  activeRooms: ActiveRoom[]
  suggestedRooms: SuggestedRoomWithSignal[]
  onOpen: (hostname: string) => void
}

export default function DiscoverRooms({ activeRooms, suggestedRooms, onOpen }: DiscoverRoomsProps) {
  const activeHosts = new Set(activeRooms.map((room) => room.hostname))
  const suggestions = suggestedRooms.filter((room) => !activeHosts.has(normalizeRoomHostname(room.hostname)))
  const row = 'h-auto w-full justify-start gap-3 rounded-lg px-2 py-2.5 text-left'
  const meta = 'block overflow-hidden text-ellipsis text-xs font-normal text-slate-600 dark:text-slate-300'

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
      <section aria-labelledby="discover-active" className="py-3">
        <h2 id="discover-active" className="mb-1 px-2 text-sm font-semibold">
          Active rooms
        </h2>
        {activeRooms.length > 0 ? (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {activeRooms.map((room) => (
              <li key={room.hostname}>
                <Button
                  type="button"
                  variant="ghost"
                  className={row}
                  onClick={() => onOpen(room.origin || room.hostname)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{room.hostname}</span>
                    <span className={meta}>
                      {room.activeUsers} {room.activeUsers === 1 ? 'person' : 'people'} · {room.signal.text}
                    </span>
                  </span>
                  <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-2 text-xs text-slate-600 dark:text-slate-300">
            Active rooms appear when participants share their site in Global.
          </p>
        )}
      </section>
      <section aria-labelledby="discover-suggested" className="border-t border-slate-200 py-3 dark:border-slate-800">
        <h2 id="discover-suggested" className="mb-1 px-2 text-sm font-semibold">
          Suggested rooms
        </h2>
        <p className="px-2 text-xs text-slate-600 dark:text-slate-300">
          Curated sites you can visit. A room may be quiet.
        </p>
        <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-800">
          {suggestions.map((room) => {
            const snapshot = buildSuggestedRoomProjectSnapshot(room)
            return (
              <li key={room.hostname}>
                <Button type="button" variant="ghost" className={row} onClick={() => onOpen(room.hostname)}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{snapshot.projectName}</span>
                    <span className={meta}>{room.hostname}</span>
                    <span className={meta}>
                      {snapshot.sourceLabel} · {snapshot.badges.filter((badge) => !badge.startsWith('TVL')).join(' · ')}
                    </span>
                  </span>
                  <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
                </Button>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
