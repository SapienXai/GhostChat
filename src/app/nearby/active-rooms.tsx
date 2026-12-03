import { browser } from 'wxt/browser'
import { ChevronRightIcon, Globe2Icon, MapPinIcon, NavigationIcon, RefreshCwIcon, SearchIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  ACTIVITY_WINDOW_SECONDS,
  initialActivity,
  localActivityRegions,
  type ActivitySnapshot,
  type RoomActivity
} from '@/domain/nearby/activity'
import { NEARBY_ACTIVITY_PORT } from '@/domain/nearby/channel'
import { scales } from '@/domain/nearby/region'
import { activityRoomLabel, type Place } from './region-picker'

export function ActiveRooms({
  frameToken,
  metro,
  places,
  locationPending,
  locationError,
  onBrowse,
  onLocate,
  onClearLocation,
  onSelect
}: {
  frameToken?: string
  metro?: string
  places: ReadonlyMap<string, Place>
  locationPending: boolean
  locationError?: string
  onBrowse: () => void
  onLocate: () => void
  onClearLocation: () => void
  onSelect: (region: string) => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [sample, setSample] = useState(initialActivity)
  const [heldRooms, setHeldRooms] = useState<RoomActivity[]>()
  const results = useRef<HTMLDivElement>(null)
  const refreshRequested = useRef(false)
  const local = localActivityRegions(metro)
  const scanning = sample.phase === 'scanning'
  const listening = sample.phase === 'listening'
  const checking = scanning || listening
  const rooms = heldRooms ?? sample.rooms
  const near = rooms.filter(({ region }) => local.includes(region))
  const elsewhere = rooms.filter(({ region }) => !local.includes(region))
  const conversations = elsewhere.filter(({ authors }) => authors > 0)
  const checkIns = elsewhere.filter(({ authors }) => authors === 0)

  useEffect(() => {
    let finished = false
    const force = refreshRequested.current
    refreshRequested.current = false
    const port = browser.runtime.connect({ name: NEARBY_ACTIVITY_PORT })
    const keepalive = setInterval(() => port.postMessage({ type: 'keepalive' }), 20_000)
    port.onMessage.addListener((next: ActivitySnapshot) => {
      setSample(next)
      if (next.phase === 'complete' || next.phase === 'error') {
        finished = true
        clearInterval(keepalive)
        port.disconnect()
      }
    })
    port.onDisconnect.addListener(() => {
      clearInterval(keepalive)
      if (!finished) setSample((current) => ({ ...current, phase: 'error', cached: current.rooms.length > 0 }))
    })
    port.postMessage({ type: 'scan', frameToken, metro, force })
    return () => {
      finished = true
      clearInterval(keepalive)
      port.disconnect()
    }
  }, [frameToken, attempt, metro])

  function holdRooms() {
    if (sample.rooms.length) setHeldRooms((current) => current ?? sample.rooms)
  }

  function releaseRooms() {
    if (!results.current?.matches(':hover, :focus-within')) setHeldRooms(undefined)
  }

  function renderRooms(items: RoomActivity[], label: string) {
    return (
      <ol aria-label={label} className="divide-y divide-[var(--gc-line)]">
        {items.map(({ region, authors, identities }) => {
          const isLocal = local.includes(region)
          const name =
            region === metro
              ? 'Your local area'
              : isLocal
                ? 'Your wider area'
                : activityRoomLabel(region, places.get(region))
          const scale = scales.find(({ length }) => length === region.length)?.label
          return (
            <li key={region}>
              <Button
                type="button"
                variant="ghost"
                className="gc-rail-button h-auto min-h-13 w-full justify-start gap-2.5 whitespace-normal px-1.5 py-2 text-left"
                aria-describedby="nearby-activity-disclosure"
                onClick={(event) => {
                  if (event.nativeEvent.isTrusted) onSelect(region)
                }}
              >
                <span className="gc-icon-tile grid size-8 shrink-0 place-items-center rounded-lg">
                  {isLocal ? (
                    <MapPinIcon className="size-4" aria-hidden="true" />
                  ) : (
                    <Globe2Icon className="size-4" aria-hidden="true" />
                  )}
                </span>
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="text-[13px] font-semibold leading-tight text-[var(--gc-ink)]">{name}</span>
                  <span className="gc-muted text-[11px]">
                    {scale} · {authors ? `${authors} ${authors === 1 ? 'writer' : 'writers'}` : 'Check-ins'} ·{' '}
                    {identities} {identities === 1 ? 'identity' : 'identities'} seen
                  </span>
                </span>
                <ChevronRightIcon className="gc-muted size-4" aria-hidden="true" />
              </Button>
            </li>
          )
        })}
      </ol>
    )
  }

  return (
    <section aria-labelledby="active-rooms-heading">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 id="active-rooms-heading" className="text-xl font-semibold tracking-tight" tabIndex={-1}>
            Active rooms
          </h1>
          <p className="gc-muted mt-1 text-xs">
            Public room activity observed in the last {ACTIVITY_WINDOW_SECONDS / 60} minutes.
          </p>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="gc-rail-button size-9 shrink-0"
          aria-label="Scan again"
          aria-describedby="nearby-scan-status"
          aria-disabled={scanning}
          onClick={(event) => {
            if (scanning || !event.nativeEvent.isTrusted) return
            setSample((current) => ({ ...current, phase: 'scanning', cached: true }))
            refreshRequested.current = true
            setAttempt((count) => count + 1)
          }}
        >
          <RefreshCwIcon aria-hidden="true" />
        </Button>
      </div>
      <p id="nearby-activity-disclosure" className="gc-muted mt-2 text-xs leading-relaxed">
        Select a room to join. Public servers can see the area and your IP. Anyone can join, and posts may be kept.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="gc-rail-button h-9 bg-[var(--gc-selected)] text-[var(--gc-accent)]"
          aria-pressed={!!metro}
          aria-busy={locationPending}
          disabled={locationPending}
          onClick={(event) => {
            if (!event.nativeEvent.isTrusted) return
            if (metro) onClearLocation()
            else onLocate()
          }}
        >
          <NavigationIcon className="size-3.5" aria-hidden="true" />
          {locationPending ? 'Waiting for location…' : 'Near me'}
        </Button>
        <Button type="button" variant="ghost" size="sm" className="gc-rail-button h-9" onClick={onBrowse}>
          <SearchIcon className="size-3.5" aria-hidden="true" /> Browse places
        </Button>
      </div>
      {locationPending && (
        <p className="gc-muted mt-2 text-xs" role="status">
          Continue in the GhostChat location window.
        </p>
      )}
      {locationError && (
        <p className="mt-2 text-xs text-rose-700 dark:text-rose-300" role="alert">
          {locationError}
        </p>
      )}
      <div
        className="mt-4"
        ref={results}
        onPointerEnter={holdRooms}
        onPointerLeave={releaseRooms}
        onFocusCapture={holdRooms}
        onBlurCapture={() => requestAnimationFrame(releaseRooms)}
      >
        {metro && (
          <section className="mb-4 border-b border-[var(--gc-line)] pb-3">
            <h2 className="text-xs font-semibold">Near you</h2>
            {near.length ? (
              renderRooms(near, 'Active rooms near you')
            ) : (
              <p className="gc-muted my-2 text-xs">
                {checking ? 'Checking your area…' : 'No recent activity found in your area.'}
              </p>
            )}
            <Button
              className="gc-rail-button -ml-1"
              size="sm"
              variant="ghost"
              aria-describedby="nearby-activity-disclosure"
              onClick={(event) => {
                if (event.nativeEvent.isTrusted) onSelect(metro)
              }}
            >
              Open your local room <ChevronRightIcon className="size-3.5" aria-hidden="true" />
            </Button>
          </section>
        )}
        {elsewhere.length > 0 && (
          <section aria-labelledby="nearby-conversations">
            <h2 id="nearby-conversations" className="mb-1 text-xs font-semibold">
              Conversations
            </h2>
            {conversations.length > 0 ? (
              renderRooms(conversations, 'Rooms with recent messages')
            ) : (
              <p className="gc-muted py-2 text-xs">No recent messages observed.</p>
            )}
          </section>
        )}
        {checkIns.length > 0 && (
          <section aria-labelledby="nearby-check-ins" className="mt-4 border-t border-[var(--gc-line)] pt-3">
            <h2 id="nearby-check-ins" className="mb-1 text-xs font-semibold">
              Recent check-ins
            </h2>
            {renderRooms(checkIns, 'Rooms with recent check-ins')}
          </section>
        )}
        {!elsewhere.length && !near.length && (
          <div className="rounded-xl border border-[var(--gc-line)] px-3 py-4">
            <p className="text-sm font-semibold">
              {checking
                ? 'Looking for conversations'
                : sample.reached
                  ? 'It’s quiet right now'
                  : 'Couldn’t reach public rooms'}
            </p>
            <p className="gc-muted mt-1 text-xs leading-relaxed">
              {checking
                ? 'Rooms appear as messages and check-ins arrive.'
                : sample.reached
                  ? 'Browse a place to start a conversation.'
                  : 'Try scanning again or browse by place.'}
            </p>
          </div>
        )}
      </div>
      <p id="nearby-scan-status" role="status" className="gc-muted mt-3 text-[11px]">
        {sample.cached && sample.phase === 'error' && 'Couldn’t update · showing last scan'}
        {sample.cached && sample.phase === 'complete' && 'Showing recent scan'}
        {scanning && (sample.cached ? 'Updating rooms…' : 'Checking public rooms…')}
        {listening && 'Listening for live activity…'}
        {sample.phase === 'complete' &&
          !sample.cached &&
          sample.reached > 0 &&
          `Checked ${sample.reached} ${sample.reached === 1 ? 'relay' : 'relays'}`}
      </p>
    </section>
  )
}
