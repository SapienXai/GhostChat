import { browser } from 'wxt/browser'
import { ArrowLeftIcon, ChevronRightIcon, Globe2Icon, RefreshCwIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { activityPlaces, initialActivity, type ActivitySnapshot } from '@/domain/nearby/activity'
import { NEARBY_ACTIVITY_PORT } from '@/domain/nearby/channel'
import type { Place } from './region-picker'

export function ActiveRooms({
  frameToken,
  onBack,
  onSelect
}: {
  frameToken?: string
  onBack: () => void
  onSelect: (place: Place) => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [sample, setSample] = useState(initialActivity)
  const [heldOrder, setHeldOrder] = useState<string[]>([])
  const heading = useRef<HTMLHeadingElement>(null)
  const list = useRef<HTMLOListElement>(null)
  const scanning = sample.phase === 'scanning'
  const rooms = heldOrder.length
    ? [...sample.rooms].sort((a, b) => {
        const order = (region: string) => {
          const index = heldOrder.indexOf(region)
          return index === -1 ? heldOrder.length : index
        }
        return order(a.region) - order(b.region)
      })
    : sample.rooms

  useEffect(() => heading.current?.focus(), [])

  useEffect(() => {
    let finished = false
    const port = browser.runtime.connect({ name: NEARBY_ACTIVITY_PORT })
    // Incoming extension messages keep the worker available in quiet rooms.
    const keepalive = setInterval(() => port.postMessage({ type: 'keepalive' }), 20_000)
    port.onMessage.addListener((next: ActivitySnapshot) => {
      setSample(next)
      if (next.phase !== 'scanning') {
        finished = true
        clearInterval(keepalive)
        port.disconnect()
      }
    })
    port.onDisconnect.addListener(() => {
      clearInterval(keepalive)
      if (!finished) setSample((current) => ({ ...current, phase: 'error' }))
    })
    port.postMessage({ type: 'scan', frameToken })
    return () => {
      finished = true
      clearInterval(keepalive)
      port.disconnect()
    }
  }, [frameToken, attempt])

  function releaseOrder() {
    if (!list.current?.matches(':hover, :focus-within')) setHeldOrder([])
  }

  return (
    <section aria-labelledby="active-rooms-heading">
      <Button type="button" size="sm" variant="ghost" className="gc-rail-button -ml-1 mb-2" onClick={onBack}>
        <ArrowLeftIcon aria-hidden="true" /> Find a place
      </Button>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 id="active-rooms-heading" className="text-lg font-semibold tracking-tight" tabIndex={-1} ref={heading}>
            Active rooms
          </h1>
          <p className="gc-muted mt-0.5 text-xs">Public chats in wide regions, ranked by recent writers.</p>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="gc-rail-button size-8"
          aria-label="Scan again"
          aria-disabled={scanning}
          onClick={(event) => {
            if (scanning || !event.nativeEvent.isTrusted) return
            setHeldOrder([])
            setSample(initialActivity)
            setAttempt((count) => count + 1)
          }}
        >
          <RefreshCwIcon aria-hidden="true" />
        </Button>
      </div>
      <p role="status" className="gc-muted my-3 text-xs">
        {scanning
          ? 'Listening for recent activity…'
          : sample.phase === 'error' || !sample.reached
            ? 'Couldn’t finish checking public rooms. Try again.'
            : rooms.length
              ? `Scan complete · ${sample.reached} of ${activityPlaces.size} regions reached`
              : `No activity observed · ${sample.reached} of ${activityPlaces.size} regions reached`}
      </p>
      {rooms.length > 0 && (
        <ol
          aria-label="Rooms by recent activity"
          className="divide-y divide-[var(--gc-line)]"
          ref={list}
          onPointerEnter={() => setHeldOrder(rooms.map(({ region }) => region))}
          onPointerLeave={releaseOrder}
          onFocusCapture={() => setHeldOrder(rooms.map(({ region }) => region))}
          onBlurCapture={() => requestAnimationFrame(releaseOrder)}
        >
          {rooms.map(({ region, authors, identities }) => {
            const preset = activityPlaces.get(region)
            if (!preset) return null
            const [name, lat, lon] = preset
            const [city, country = city!] = name.split(', ')
            return (
              <li key={region}>
                <Button
                  type="button"
                  variant="ghost"
                  className="gc-rail-button h-auto min-h-14 w-full justify-start gap-2.5 whitespace-normal px-2 py-2 text-left"
                  onClick={() => onSelect([city!, country, lat, lon])}
                >
                  <span className="gc-icon-tile grid size-8 shrink-0 place-items-center rounded-lg">
                    <Globe2Icon className="size-4" aria-hidden="true" />
                  </span>
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="truncate text-[13px] font-semibold">{name}</span>
                    <span className="gc-muted text-[11px] leading-tight">
                      {authors} recent {authors === 1 ? 'writer' : 'writers'} · {identities} observed{' '}
                      {identities === 1 ? 'identity' : 'identities'}
                    </span>
                  </span>
                  <ChevronRightIcon className="gc-muted size-4" aria-hidden="true" />
                </Button>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
