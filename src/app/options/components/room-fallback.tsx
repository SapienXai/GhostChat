import { useEffect, useId, useState } from 'react'
import { browser } from 'wxt/browser'
import { consentKey } from '@/domain/unified/channel'
import { parseRoomId } from '@/utils/roomRouting'

function requestedRoom() {
  const value = new URLSearchParams(window.location.hash.slice(1)).get('fallback')
  return value ? parseRoomId(value) : null
}

export default function RoomFallback() {
  const [room] = useState(requestedRoom)
  const [enabled, setEnabled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const label = useId()
  const description = useId()
  const key = room ? consentKey(room.roomId) : undefined

  useEffect(() => {
    if (!key) return
    let current = true
    let changed = false
    const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== 'local' || !changes[key]) return
      changed = true
      setEnabled(changes[key].newValue === true)
    }
    browser.storage.onChanged.addListener(onChanged)
    void (async () => {
      try {
        const saved = await browser.storage.local.get(key)
        if (current && !changed) setEnabled(saved[key] === true)
      } catch {
        if (current) setError(true)
      } finally {
        if (current) setLoading(false)
      }
    })()
    return () => {
      current = false
      browser.storage.onChanged.removeListener(onChanged)
    }
  }, [key])

  if (!room || !key) return null

  async function save(value: boolean) {
    if (!key) return
    setLoading(true)
    setError(false)
    try {
      if (value) await browser.storage.local.set({ [key]: true })
      else await browser.storage.local.remove(key)
      setEnabled(value)
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  return (
    <section
      aria-labelledby={label}
      className="mb-6 space-y-2 rounded-xl border border-slate-200 p-4 dark:border-slate-800"
    >
      <h2 id={label} className="text-sm font-semibold">
        Connection fallback for {room.type === 'domain' ? room.hostname : 'Global'}
      </h2>
      <p id={description} className="text-sm text-slate-600 dark:text-slate-300">
        {room.type === 'domain'
          ? `Public relays can infer participation in ${room.hostname} from its room tag.`
          : 'Public relays can see participation in the Global lobby.'}{' '}
        They can see IP addresses, public keys and timing and may retain encrypted messages. Short text, your display
        name and a small avatar can be shared with opted-in recipients when direct delivery fails.
      </p>
      <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          className="accent-sky-700"
          aria-describedby={description}
          checked={enabled}
          disabled={loading}
          onChange={(event) => {
            if (event.nativeEvent.isTrusted) void save(event.currentTarget.checked)
          }}
        />
        Allow connection fallback in this room
      </label>
      <p className="text-xs text-slate-600 dark:text-slate-300">Return to the chat to use this preference.</p>
      {error && <p role="alert">Could not save your connection preference.</p>}
    </section>
  )
}
