import { browser, type Browser } from 'wxt/browser'
import { BanIcon, CornerDownLeftIcon, MapPinIcon, VolumeXIcon } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import MessageInput from '../content/components/message-input'
import MessageItem from '../content/components/message-item'
import { composerFrame, composerSend } from '../content/components/composer-style'
import { Button } from '@/components/ui/button'
import { MessageType } from '@/domain/protocol/messageType'
import { MAX_TEXT } from '@/domain/nearby/adapter'
import { blockedKey, NEARBY_PORT, type NearbyMessage, type NearbyOutput } from '@/domain/nearby/channel'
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
import '@/assets/styles/tailwind.css'

type Selection = { region: string; label: string; manual: boolean }
const initialStatus = { connected: 0, observed: 0, offline: false, unavailable: false }

function blockList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((key): key is string => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)).slice(-200)
    : []
}

function Nearby() {
  const [mode, setMode] = useState<UserInfo['themeMode']>('system')
  const theme = useExtensionTheme(mode)
  const [place, setPlace] = useState<Place>()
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

  const area = location ?? (place && regionAt(place[2], place[3]))
  const scope = scales.find((item) => item.length === scale)?.label ?? ''
  const visible = messages.filter((item) => !muted.includes(item.author) && !blocked.includes(item.author))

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
      current.postMessage({ type: 'join', region: room!.region })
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
  }, [room])

  async function locate() {
    setLocating(true)
    setError('')
    try {
      const allowed = await browser.permissions.request({ permissions: ['geolocation'] })
      if (!allowed || !navigator.geolocation) throw new Error('Location unavailable')
      const region = await new Promise<string | undefined>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(
          ({ coords }) => resolve(regionAt(coords.latitude, coords.longitude)),
          reject,
          { enableHighAccuracy: false, maximumAge: 0, timeout: 10_000 }
        )
      )
      if (!region) throw new Error('Location unavailable')
      setPlace(undefined)
      setLocation(region)
    } catch {
      setError('Location is unavailable. You can choose a region manually.')
    } finally {
      setLocating(false)
    }
  }

  function leave() {
    setRoom(undefined)
    setStatus(initialStatus)
    setAgreed(false)
    setLocation(undefined)
    setMessages([])
    setDraft('')
    setSubmitting(false)
    setError('')
    requestAnimationFrame(() => joinHeading.current?.focus())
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
      label: place ? placeLabel(place) : 'Around your location'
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
    <div className={theme}>
      <main className="gc-page min-h-dvh px-2.5 py-4 font-sans sm:px-8 sm:py-10">
        <section className="gc-surface mx-auto flex w-full max-w-[680px] flex-col rounded-2xl border">
          <header className="gc-toolbar flex items-center gap-3 rounded-t-2xl border-b px-4 py-3 sm:px-5">
            <span className="gc-icon-tile grid size-10 shrink-0 place-items-center rounded-xl">
              <MapPinIcon className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              {room ? (
                <h1 className="truncate text-lg font-semibold tracking-tight" ref={roomHeading} tabIndex={-1}>
                  {room.label}
                </h1>
              ) : (
                <h1 className="text-lg font-semibold tracking-tight" ref={joinHeading} tabIndex={-1}>
                  Nearby
                </h1>
              )}
              <p className="text-xs text-slate-600 dark:text-slate-300">
                GhostChat · {room ? scope : 'Public regional chat'}
              </p>
            </div>
            {room ? (
              <Button type="button" size="sm" variant="outline" onClick={leave}>
                Leave
              </Button>
            ) : (
              <a href="options.html" className="gc-muted text-xs font-medium underline-offset-4 hover:underline">
                Settings
              </a>
            )}
          </header>
          {room ? (
            <>
              <div className="gc-toolbar gc-muted flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-4 py-2 text-xs">
                <span role="status" className="flex items-center gap-1.5">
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
                  {status.observed} {status.observed === 1 ? 'recent identity' : 'recent identities'}
                </span>
              </div>
              <div
                role="log"
                aria-label="Nearby messages"
                className="min-h-44 flex-1 overscroll-contain overflow-y-auto bg-[var(--gc-canvas)] px-3 py-4 sm:min-h-72"
                style={{ maxHeight: '60dvh' }}
                ref={logRef}
              >
                {!visible.length && (
                  <p className="px-1 text-sm text-slate-600 dark:text-slate-300">No new public messages here yet.</p>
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
                        {message.publication}
                      </p>
                    )}
                  </div>
                ))}
              </div>
              <form
                className="gc-toolbar rounded-b-2xl border-t px-3 py-2"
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
          ) : (
            <form className="space-y-4 p-4 sm:p-5" onSubmit={join}>
              <p className="gc-muted text-sm leading-relaxed">
                Join a public regional conversation with GhostChat and compatible BitChat users.
              </p>
              <RegionPicker
                place={place}
                preferences={preferences}
                onFavorite={toggleFavorite}
                onPlace={(value) => {
                  setPlace(value)
                  setLocation(undefined)
                  setError('')
                }}
                onLocate={() => void locate()}
                locating={locating}
                usingLocation={!!location}
              />
              <div className="grid min-w-0 grid-cols-2 gap-2.5">
                <label className="grid min-w-0 gap-1 text-xs font-semibold">
                  Area size
                  <select
                    className={nearbyField}
                    value={scale}
                    onChange={(event) => setScale(Number(event.target.value))}
                  >
                    {scales.map((item) => (
                      <option key={item.length} value={item.length}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid min-w-0 gap-1 text-xs font-semibold">
                  Regional nickname <span className="sr-only">optional</span>
                  <input
                    className={nearbyField}
                    value={nickname}
                    onChange={(event) => setNickname(event.target.value)}
                    maxLength={32}
                    placeholder="Guest"
                  />
                </label>
              </div>
              <p className="gc-muted text-xs leading-relaxed">
                Areas are map grid cells. Choose the same place and area size to meet in BitChat.
              </p>
              <label className="gc-muted flex cursor-pointer items-start gap-2 rounded-xl bg-[var(--gc-canvas)] p-3 text-sm">
                <input
                  type="checkbox"
                  checked={agreed}
                  className="mt-1"
                  onChange={(event) => setAgreed(event.target.checked)}
                />
                <span>
                  I understand that joining shares my selected area and IP with public servers. Posts and activity are
                  public and may be stored. Anyone can join any area.
                </span>
              </label>
              <Button type="submit" className="gc-primary h-10" disabled={!area || !agreed || locating}>
                Join Nearby
              </Button>
            </form>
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

createRoot(document.getElementById('root')!).render(<Nearby />)
