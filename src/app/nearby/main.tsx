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
import { cities, regionAt, scales } from '@/domain/nearby/region'
import { USER_INFO_STORAGE_KEY } from '@/constants/config'
import type { UserInfo } from '@/domain/UserInfo'
import useExtensionTheme from '@/hooks/useExtensionTheme'
import { cn } from '@/utils'
import '@/assets/styles/tailwind.css'

type Selection = { region: string; label: string; manual: boolean }
const selectStyle =
  'h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-900'
const initialStatus = { connected: 0, observed: 0, offline: false, unavailable: false }

function blockList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((key): key is string => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)).slice(-200)
    : []
}

function Nearby() {
  const [mode, setMode] = useState<UserInfo['themeMode']>('system')
  const theme = useExtensionTheme(mode)
  const [city, setCity] = useState('')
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

  const place = city ? cities[Number(city)] : undefined
  const area = location ?? (place && regionAt(place[1], place[2]))
  const scope = scales.find((item) => item.length === scale)?.label ?? ''
  const visible = messages.filter((item) => !muted.includes(item.author) && !blocked.includes(item.author))

  useEffect(() => {
    let live = true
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
      setCity('')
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
    portRef.current.postMessage({ type: 'publish', text: draft.trim(), manual: room.manual, name: '' })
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
    setRoom({ region: area.slice(0, scale), manual: !location, label: place?.[0] ?? 'Around your location' })
  }

  return (
    <div className={theme}>
      <main className="min-h-dvh bg-slate-50 px-3 py-4 font-sans text-slate-900 sm:px-6 sm:py-8 dark:bg-slate-950 dark:text-slate-100">
        <section className="mx-auto flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200">
              <MapPinIcon className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              {room ? (
                <h1 className="truncate text-base font-semibold" ref={roomHeading} tabIndex={-1}>
                  {room.label}
                </h1>
              ) : (
                <h1 className="text-base font-semibold" ref={joinHeading} tabIndex={-1}>
                  Nearby
                </h1>
              )}
              <p className="text-xs text-slate-600 dark:text-slate-300">
                GhostChat · {room ? scope : 'Public regional chat'}
              </p>
            </div>
            {room && (
              <Button type="button" size="sm" variant="outline" onClick={leave}>
                Leave
              </Button>
            )}
          </header>
          {room ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-slate-200 px-4 py-2 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-300">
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
                className="min-h-44 flex-1 overflow-y-auto px-3 py-4 sm:min-h-72"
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
                className="border-t border-slate-200 px-3 py-2 dark:border-slate-800"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (event.nativeEvent.isTrusted) publish()
                }}
              >
                <p id="nearby-public" className="mb-1 px-1 text-[11px] text-slate-600 dark:text-slate-300">
                  Posts are public and may be kept by others.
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
                        event.nativeEvent.isComposing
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
              <p className="text-sm text-slate-700 dark:text-slate-200">
                Talk with GhostChat and compatible BitChat users in the same region.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1 text-sm font-medium">
                  Choose a city
                  <select
                    className={selectStyle}
                    value={city}
                    disabled={locating}
                    onChange={(event) => {
                      setCity(event.target.value)
                      setLocation(undefined)
                      setError('')
                    }}
                  >
                    <option value="">{location ? 'Using approximate location' : 'Select a city'}</option>
                    {cities.map(([name], index) => (
                      <option key={name} value={index}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1 text-sm font-medium">
                  Area size
                  <select
                    className={selectStyle}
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
              </div>
              <Button type="button" size="sm" variant="outline" disabled={locating} onClick={() => void locate()}>
                {locating ? 'Getting location…' : 'Use approximate location'}
              </Button>
              <label className="flex cursor-pointer items-start gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700 dark:bg-slate-950 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={agreed}
                  className="mt-1"
                  onChange={(event) => setAgreed(event.target.checked)}
                />
                <span>
                  I understand that joining shares the selected approximate area and my IP with public servers. Posts
                  and activity are public and may be stored. A person can join any region.
                </span>
              </label>
              <Button type="submit" disabled={!area || !agreed || locating}>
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
