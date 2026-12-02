import { browser, type Browser } from 'wxt/browser'
import {
  ArrowLeftIcon,
  BanIcon,
  CornerDownLeftIcon,
  MapPinIcon,
  MessageCircleIcon,
  StarIcon,
  VolumeXIcon
} from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import MessageInput from '../content/components/message-input'
import MessageItem from '../content/components/message-item'
import { composerFrame, composerSend } from '../content/components/composer-style'
import { Button } from '@/components/ui/button'
import { MessageType } from '@/domain/protocol/messageType'
import { MAX_TEXT } from '@/domain/nearby/adapter'
import {
  blockedKey,
  NEARBY_FRAME_READY,
  NEARBY_PORT,
  type NearbyMessage,
  type NearbyOutput
} from '@/domain/nearby/channel'
import { EVENT } from '@/constants/event'
import { messenger } from '@/messenger'
import { activityPlaces } from '@/domain/nearby/activity'
import { NEARBY_LOCATION_PORT, type LocationResult } from '@/domain/nearby/location'
import { regionAt, scales } from '@/domain/nearby/region'
import { USER_INFO_STORAGE_KEY } from '@/constants/config'
import type { UserInfo } from '@/domain/UserInfo'
import useExtensionTheme from '@/hooks/useExtensionTheme'
import { cn } from '@/utils'
import {
  initialPlaces,
  nearbyField,
  placeLabel,
  readPlaces,
  RegionPicker,
  savePlaces,
  type Place
} from './region-picker'
import { ActiveRooms } from './active-rooms'
import '@/assets/styles/tailwind.css'

type Selection = { region: string; label: string; manual: boolean }
const initialStatus = { connected: 0, observed: 0, offline: false, unavailable: false }

function blockList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((key): key is string => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)).slice(-200)
    : []
}

function Nearby({ frameToken }: { frameToken?: string }) {
  const [mode, setMode] = useState<UserInfo['themeMode']>('system')
  const theme = useExtensionTheme(mode)
  const [place, setPlace] = useState<Place>()
  const [browsing, setBrowsing] = useState(false)
  const [nearbyArea, setNearbyArea] = useState<string>()
  const [locationError, setLocationError] = useState<string>()
  const cancelLocation = useRef<(() => void) | undefined>(undefined)
  const [preferences, setPreferences] = useState(initialPlaces)
  const [nickname, setNickname] = useState('')
  const [location, setLocation] = useState<string>()
  const [locating, setLocating] = useState(false)
  const [scale, setScale] = useState<number>(4)
  const [agreed, setAgreed] = useState(false)
  const [room, setRoom] = useState<Selection>()
  const [status, setStatus] = useState(initialStatus)
  const [messages, setMessages] = useState<NearbyMessage[]>([])
  const [muted, setMuted] = useState<string[]>([])
  const [blocked, setBlocked] = useState<string[]>([])
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [lastAction, setLastAction] = useState<{ name: string; author: string; block: boolean }>()
  const portRef = useRef<Browser.runtime.Port | undefined>(undefined)
  const logRef = useRef<HTMLDivElement>(null)
  const roomHeading = useRef<HTMLHeadingElement>(null)
  const joinHeading = useRef<HTMLHeadingElement>(null)
  const previousArea = useRef(false)

  const area = location ?? (place && regionAt(place[2], place[3]))
  const placeName = place ? placeLabel(place) : 'Around your location'
  const scope = scales.find((item) => item.length === scale)?.label ?? ''
  const visible = messages.filter((item) => !muted.includes(item.author) && !blocked.includes(item.author))

  useEffect(() => {
    // Moderation menus portal into the extension document body.
    document.documentElement.classList.toggle('dark', theme === 'dark')
  }, [theme])

  useEffect(() => {
    const hasArea = !!area
    if (!room && previousArea.current !== hasArea) joinHeading.current?.focus()
    previousArea.current = hasArea
  }, [area, room])

  useEffect(() => {
    let live = true
    void readPlaces()
      .then((value) => {
        if (live) setPreferences(value)
      })
      .catch(() => {})
    const updateMode = (value: unknown) => {
      const preference = (value as Partial<UserInfo> | undefined)?.themeMode
      if (preference === 'light' || preference === 'dark' || preference === 'system') setMode(preference)
    }
    void browser.storage.sync
      .get(USER_INFO_STORAGE_KEY)
      .then((result) => {
        if (live) updateMode(result[USER_INFO_STORAGE_KEY])
      })
      .catch(() => {})
    void browser.storage.local
      .get(blockedKey)
      .then((result) => {
        if (live) setBlocked(blockList(result[blockedKey]))
      })
      .catch(() => {})
    const updateBlocked = (changes: Record<string, Browser.storage.StorageChange>, storageArea: string) => {
      if (storageArea === 'local' && changes[blockedKey]) setBlocked(blockList(changes[blockedKey].newValue))
      if (storageArea === 'sync' && changes[USER_INFO_STORAGE_KEY]) updateMode(changes[USER_INFO_STORAGE_KEY].newValue)
    }
    browser.storage.onChanged.addListener(updateBlocked)
    return () => {
      live = false
      browser.storage.onChanged.removeListener(updateBlocked)
    }
  }, [])

  useEffect(() => {
    if (!room) return
    let closed = false
    let terminal = false
    let attempts = 0
    let retry: ReturnType<typeof setTimeout>
    let current: Browser.runtime.Port | undefined
    function connect() {
      current = browser.runtime.connect({ name: NEARBY_PORT })
      portRef.current = current
      current.onMessage.addListener((item: NearbyOutput) => {
        if (item.type === 'status') {
          attempts = 0
          setStatus(item)
        } else if (item.type === 'message') {
          const log = logRef.current
          const atEnd = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 72
          setMessages((previous) =>
            previous.some((message) => message.id === item.message.id)
              ? previous
              : [...previous.slice(-119), item.message]
          )
          if (item.submitted) {
            setDraft('')
            setSubmitting(false)
          }
          if (atEnd || item.message.own) requestAnimationFrame(() => log?.scrollTo({ top: log.scrollHeight }))
        } else if (item.type === 'publication') {
          setMessages((previous) =>
            previous.map((message) => (message.id === item.id ? { ...message, publication: item.state } : message))
          )
        } else if (item.type === 'error') {
          setError(item.text)
          setSubmitting(false)
          if (item.terminal) {
            terminal = true
            current?.disconnect()
          }
        }
      })
      current.onDisconnect.addListener(() => {
        portRef.current = undefined
        if (closed || terminal) return
        setStatus({ ...initialStatus, offline: !navigator.onLine })
        setSubmitting(false)
        setMessages((previous) =>
          previous.map((message) =>
            message.publication === 'Publishing' ? { ...message, publication: 'Publish unconfirmed' } : message
          )
        )
        retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** attempts++) + Math.random() * 400)
      })
      current.postMessage({ type: 'join', region: room!.region, frameToken })
    }
    connect()
    const ping = setInterval(() => portRef.current?.postMessage({ type: 'ping' }), 24_000)
    roomHeading.current?.focus()
    return () => {
      closed = true
      portRef.current = undefined
      current?.disconnect()
      clearTimeout(retry)
      clearInterval(ping)
    }
  }, [room, frameToken])

  useEffect(() => () => cancelLocation.current?.(), [])

  function locate() {
    if (cancelLocation.current) return
    setLocating(true)
    setLocationError(undefined)
    const request = browser.runtime.connect({ name: NEARBY_LOCATION_PORT })
    const keepalive = setInterval(() => request.postMessage({ type: 'keepalive' }), 20_000)
    function stop() {
      clearInterval(keepalive)
      if (cancelLocation.current !== cancel) return false
      cancelLocation.current = undefined
      setLocating(false)
      return true
    }
    function cancel() {
      stop()
      request.disconnect()
    }
    cancelLocation.current = cancel
    request.onDisconnect.addListener(() => {
      if (stop()) setLocationError('Location interrupted. Try Near me again or browse by place.')
    })
    request.onMessage.addListener((result: LocationResult) => {
      if (!stop()) return
      request.disconnect()
      if (result.status === 'located') {
        setNearbyArea(result.region)
        return
      }
      if (result.status !== 'cancelled') {
        setLocationError(
          {
            denied: 'Location access was blocked. Check your browser and system settings or browse by place.',
            unavailable: 'Your device couldn’t provide a location. Try again or browse by place.',
            timeout: 'Location took too long. Try again or browse by place.'
          }[result.status]
        )
      }
    })
    request.postMessage({ type: 'locate', frameToken })
  }

  function chooseActivity(region: string) {
    cancelLocation.current?.()
    const local = nearbyArea && (region === nearbyArea.slice(0, 4) || region === nearbyArea.slice(0, 2))
    if (local) {
      setPlace(undefined)
      setLocation(nearbyArea)
    } else {
      const preset = activityPlaces.get(region)
      if (!preset) return
      const [name, lat, lon] = preset
      const [city, country = city!] = name.split(', ')
      setPlace([city!, country, lat, lon])
      setLocation(undefined)
    }
    setScale(region.length)
    setError('')
  }

  function leave(keepLocation = false) {
    setRoom(undefined)
    setStatus(initialStatus)
    setAgreed(false)
    if (!keepLocation) setLocation(undefined)
    setMessages([])
    setDraft('')
    setSubmitting(false)
    setError('')
    setLastAction(undefined)
    requestAnimationFrame(() => joinHeading.current?.focus())
  }

  function changePlace() {
    leave()
    setPlace(undefined)
    setLocation(undefined)
    setBrowsing(true)
  }

  function widenArea() {
    leave(true)
    setScale(scale === 5 ? 4 : 2)
  }

  function publish() {
    if (!portRef.current || !room || !status.connected || submitting || !draft.trim()) return
    setError('')
    setSubmitting(true)
    portRef.current.postMessage({ type: 'publish', text: draft.trim(), manual: room.manual, name: nickname.trim() })
  }

  async function moderate(message: NearbyMessage, block: boolean) {
    if (block) {
      try {
        const stored = blockList((await browser.storage.local.get(blockedKey))[blockedKey])
        await browser.storage.local.set({ [blockedKey]: [...new Set([...stored, message.author])].slice(-200) })
      } catch {
        setError('Could not save this block.')
        return
      }
    } else {
      setMuted((previous) => [...new Set([...previous, message.author])].slice(-120))
    }
    setLastAction({ name: message.name, author: message.author, block })
    roomHeading.current?.focus()
  }

  async function undo() {
    if (!lastAction) return
    if (lastAction.block) {
      try {
        const stored = blockList((await browser.storage.local.get(blockedKey))[blockedKey])
        await browser.storage.local.set({ [blockedKey]: stored.filter((key) => key !== lastAction.author) })
      } catch {
        setError('Could not remove this block.')
        return
      }
    } else {
      setMuted((previous) => previous.filter((key) => key !== lastAction.author))
    }
    setLastAction(undefined)
  }

  function join(event: FormEvent) {
    event.preventDefault()
    if (!event.nativeEvent.isTrusted || !agreed || !area || locating) return
    setError('')
    if (!location && place) {
      const value = placeLabel(place)
      const next = {
        ...preferences,
        recent: [value, ...preferences.recent.filter((item) => item !== value)].slice(0, 5)
      }
      setPreferences(next)
      void savePlaces(next).catch(() => {})
    }
    setRoom({
      region: area.slice(0, scale),
      manual: !location,
      label: placeName
    })
  }

  const toggleFavorite = (item: Place) => {
    const label = placeLabel(item)
    const favorites = preferences.favorites.includes(label)
      ? preferences.favorites.filter((value) => value !== label)
      : [label, ...preferences.favorites].slice(0, 12)
    const next = { ...preferences, favorites }
    setPreferences(next)
    void savePlaces(next).catch(() => setError('Could not save this favorite.'))
  }

  return (
    <div className={cn(theme, 'font-sans')}>
      <main className={cn('gc-page', frameToken ? 'h-dvh' : 'min-h-dvh px-2.5 py-4 sm:px-8 sm:py-10')}>
        <section
          className={cn(
            'gc-surface mx-auto flex w-full flex-col',
            frameToken ? 'h-full' : 'max-w-[680px] rounded-2xl border'
          )}
        >
          {room && (
            <header className="gc-toolbar flex shrink-0 items-center gap-2.5 border-b px-3 py-2.5">
              <span className="gc-icon-tile grid size-9 shrink-0 place-items-center rounded-xl">
                <MapPinIcon className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-sm font-semibold tracking-tight" ref={roomHeading} tabIndex={-1}>
                  {room.label}
                </h1>
                <div className="gc-muted flex flex-wrap items-center gap-x-1.5 text-[11px]">
                  <span>{scope}</span>
                  <span aria-hidden="true">·</span>
                  <span>Public chat</span>
                </div>
              </div>
              <Button type="button" size="sm" variant="ghost" className="gc-rail-button" onClick={() => leave()}>
                Leave
              </Button>
            </header>
          )}
          {room ? (
            <>
              <div className="gc-toolbar gc-muted flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-4 py-2 text-xs">
                <span
                  role="status"
                  className="flex items-center gap-1.5"
                  title={status.connected ? 'Connected to public chat servers' : undefined}
                >
                  <span
                    className={cn('size-1.5 rounded-full bg-slate-400', status.connected > 0 && 'bg-emerald-500')}
                    aria-hidden="true"
                  />
                  {status.connected
                    ? 'Connected'
                    : status.offline
                      ? 'Offline'
                      : status.unavailable
                        ? 'Nearby unavailable · retrying'
                        : 'Looking for a connection'}
                </span>
                <span title="Observed signing keys. A key does not verify a person or location.">
                  {status.observed
                    ? `${status.observed} recent ${status.observed === 1 ? 'identity' : 'identities'}`
                    : status.connected > 0
                      ? 'No recent activity'
                      : ''}
                </span>
              </div>
              <div
                role="log"
                aria-label="Nearby messages"
                className={cn(
                  'flex min-h-0 flex-1 flex-col gap-2 overscroll-contain overflow-y-auto bg-[var(--gc-canvas)] px-3 py-3',
                  !frameToken && 'min-h-56 max-h-[60dvh] sm:min-h-72'
                )}
                ref={logRef}
              >
                {!visible.some((message) => !message.own) && (
                  <div className="flex w-full flex-col items-start gap-1.5 rounded-xl px-2 py-3">
                    <span className="gc-icon-tile grid size-8 place-items-center rounded-lg">
                      <MessageCircleIcon className="size-4" aria-hidden="true" />
                    </span>
                    <p className="text-sm font-semibold">
                      {status.connected
                        ? 'It’s quiet in this area'
                        : status.offline
                          ? 'You’re offline'
                          : 'Checking this area'}
                    </p>
                    <p className="gc-muted text-xs leading-relaxed">
                      {status.connected
                        ? 'No new messages from other participants in this area. Nearby shows live activity since you joined.'
                        : 'New messages appear when Nearby connects.'}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {scale > 2 && (
                        <Button type="button" variant="ghost" size="sm" className="gc-rail-button" onClick={widenArea}>
                          Widen area
                        </Button>
                      )}
                      <Button type="button" variant="ghost" size="sm" className="gc-rail-button" onClick={changePlace}>
                        Change place
                      </Button>
                    </div>
                  </div>
                )}
                {visible.map((message, index) => (
                  <div key={message.id}>
                    <MessageItem
                      index={index}
                      data={{
                        id: message.id,
                        type: MessageType.Normal,
                        userId: message.author,
                        username: message.name,
                        userAvatar: '',
                        body: message.text,
                        sendTime: message.time,
                        receiveTime: message.time,
                        likeUsers: [],
                        hateUsers: [],
                        atUsers: []
                      }}
                      isOwnMessage={message.own}
                      like={false}
                      hate={false}
                      plainText
                      onMuteAuthor={message.own ? undefined : () => void moderate(message, false)}
                      onBlockAuthor={message.own ? undefined : () => void moderate(message, true)}
                    />
                    {message.publication && (
                      <p className="mt-1 px-3 text-right text-[11px] text-slate-600 dark:text-slate-300" role="status">
                        {message.publication === 'Published' ? 'Accepted by a public server' : message.publication}
                      </p>
                    )}
                  </div>
                ))}
              </div>
              <form
                className={cn('gc-toolbar shrink-0 border-t px-3 py-2', !frameToken && 'rounded-b-2xl')}
                onSubmit={(event) => {
                  event.preventDefault()
                  if (event.nativeEvent.isTrusted) publish()
                }}
              >
                <p id="nearby-public" className="mb-1 px-1 text-[11px] text-slate-600 dark:text-slate-300">
                  Public posts may be kept by others. This view clears when you leave.
                </p>
                <div className={composerFrame}>
                  <MessageInput
                    className="flex-1"
                    value={draft}
                    placeholder="Write a public message…"
                    label="Nearby message"
                    descriptionId="nearby-public"
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (
                        event.key !== 'Enter' ||
                        event.shiftKey ||
                        event.altKey ||
                        event.ctrlKey ||
                        event.metaKey ||
                        event.nativeEvent.isComposing ||
                        event.nativeEvent.keyCode === 229
                      )
                        return
                      event.preventDefault()
                      if (event.nativeEvent.isTrusted) publish()
                    }}
                    maxLength={MAX_TEXT}
                  />
                  <Button
                    type="submit"
                    size="sm"
                    className={composerSend}
                    disabled={!status.connected || !draft.trim() || submitting}
                  >
                    Post <CornerDownLeftIcon className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </form>
            </>
          ) : !area && !browsing ? (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
              <ActiveRooms
                key={nearbyArea?.slice(0, 4) ?? 'global'}
                frameToken={frameToken}
                metro={nearbyArea?.slice(0, 4)}
                locationPending={locating}
                locationError={locationError}
                onBrowse={() => {
                  cancelLocation.current?.()
                  setBrowsing(true)
                  requestAnimationFrame(() => joinHeading.current?.focus())
                }}
                onLocate={locate}
                onClearLocation={() => {
                  setNearbyArea(undefined)
                  setLocationError(undefined)
                }}
                onSelect={chooseActivity}
              />
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3.5 sm:px-5">
              {!area && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="gc-rail-button -ml-1 mb-3"
                  onClick={() => {
                    setBrowsing(false)
                    requestAnimationFrame(() => document.getElementById('active-rooms-heading')?.focus())
                  }}
                >
                  <ArrowLeftIcon className="size-3.5" aria-hidden="true" /> Active rooms
                </Button>
              )}
              <div className="mb-3 flex items-start gap-2.5">
                <span className="gc-icon-tile grid size-10 shrink-0 place-items-center rounded-xl">
                  <MapPinIcon className="size-[18px]" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h1 className="text-lg font-semibold leading-tight tracking-tight" ref={joinHeading} tabIndex={-1}>
                    {area ? placeName : 'Browse places'}
                  </h1>
                  <p className="gc-muted mt-0.5 text-xs leading-relaxed">
                    {area ? 'Choose an area for public chat.' : 'Find public chats by city or region.'}
                  </p>
                </div>
              </div>
              {!area ? (
                <RegionPicker
                  preferences={preferences}
                  onPlace={(value) => {
                    setPlace(value)
                    setScale(4)
                    setLocation(undefined)
                    setError('')
                  }}
                />
              ) : (
                <form id="nearby-join" className="flex flex-col gap-2.5" onSubmit={join}>
                  <div className="flex flex-wrap gap-1.5">
                    <Button type="button" size="sm" variant="ghost" className="gc-rail-button" onClick={changePlace}>
                      <ArrowLeftIcon className="size-3.5" aria-hidden="true" /> Change place
                    </Button>
                    {place && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="gc-rail-button"
                        aria-label="Favorite region"
                        aria-pressed={preferences.favorites.includes(placeLabel(place))}
                        onClick={() => toggleFavorite(place)}
                      >
                        <StarIcon
                          aria-hidden="true"
                          className={preferences.favorites.includes(placeLabel(place)) ? 'fill-current' : undefined}
                        />
                        Save place
                      </Button>
                    )}
                  </div>
                  <fieldset className="min-w-0">
                    <legend className="mb-1.5 text-xs font-semibold">Area size</legend>
                    <div className="grid grid-cols-3 gap-1 rounded-xl border border-[var(--gc-line)] bg-[var(--gc-canvas)] p-1">
                      {scales.map((item) => (
                        <label key={item.length} className="min-w-0 cursor-pointer">
                          <input
                            type="radio"
                            name="nearby-scale"
                            className="peer sr-only"
                            checked={scale === item.length}
                            onChange={() => setScale(item.length)}
                          />
                          <span className="gc-rail-button flex min-h-8 items-center justify-center rounded-lg px-1 text-center text-[11px] font-semibold peer-checked:bg-[var(--gc-selected)] peer-checked:text-[var(--gc-accent)] peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--gc-focus)]">
                            {item.label}
                          </span>
                        </label>
                      ))}
                    </div>
                    <p className="gc-muted mt-1.5 text-[11px] leading-relaxed">
                      Choose the same place and area size as the people you want to meet.
                    </p>
                  </fieldset>
                  <details className="text-xs">
                    <summary className="gc-muted w-fit cursor-pointer rounded-sm font-medium">
                      Add a nickname (optional)
                    </summary>
                    <label className="mt-2 grid gap-1 font-semibold">
                      Regional nickname
                      <input
                        className={nearbyField}
                        value={nickname}
                        onChange={(event) => setNickname(event.target.value)}
                        maxLength={32}
                        placeholder="Guest"
                      />
                    </label>
                  </details>
                  <label className="gc-muted flex cursor-pointer items-start gap-2 rounded-xl border border-[var(--gc-line)] p-2.5 text-xs leading-relaxed">
                    <input
                      type="checkbox"
                      checked={agreed}
                      className="mt-0.5 size-4 shrink-0 accent-[var(--gc-accent)]"
                      onChange={(event) => setAgreed(event.target.checked)}
                    />
                    <span>
                      I understand that joining shares my area and IP with public servers. Anyone can join. Public posts
                      and activity may be kept.
                    </span>
                  </label>
                </form>
              )}
            </div>
          )}
          {!room && area && (
            <div className={cn('gc-toolbar shrink-0 border-t px-3.5 py-2.5 sm:px-5', !frameToken && 'rounded-b-2xl')}>
              <Button
                form="nearby-join"
                type="submit"
                className="gc-primary h-10 w-full"
                disabled={!agreed || locating}
              >
                Join Nearby
              </Button>
            </div>
          )}
          {lastAction && (
            <p className="flex items-center gap-2 px-4 pb-2 text-xs text-slate-600 dark:text-slate-300" role="status">
              {lastAction.block ? (
                <BanIcon size={13} aria-hidden="true" />
              ) : (
                <VolumeXIcon size={13} aria-hidden="true" />
              )}
              {lastAction.name} {lastAction.block ? 'blocked' : 'muted'}
              <button className="font-semibold underline" type="button" onClick={() => void undo()}>
                Undo
              </button>
            </p>
          )}
          {error && (
            <p className="px-4 pb-3 text-sm text-rose-700 dark:text-rose-300" role="alert">
              {error}
            </p>
          )}
        </section>
      </main>
    </div>
  )
}

async function mount() {
  const root = document.getElementById('root')!
  if (window.top === window) {
    if (window.location.pathname === '/nearby.html') createRoot(root).render(<Nearby />)
    return
  }
  const frameToken = new URLSearchParams(window.location.hash.slice(1)).get('widget')
  if (!frameToken || !(await messenger.sendMessage(EVENT.NEARBY_FRAME_AUTH, frameToken).catch(() => false))) {
    root.dataset.access = 'denied'
    return
  }
  createRoot(root).render(<Nearby frameToken={frameToken} />)
  // The parent receives readiness only. Room, position and identity stay in extension contexts.
  window.parent.postMessage(NEARBY_FRAME_READY, '*')
}
void mount()
