import { useEffect, useState } from 'react'
import { browser } from 'wxt/browser'
import { Button } from '@/components/ui/button'
import { EVENT } from '@/constants/event'
import { messenger } from '@/messenger'
import { activateWebsiteRelay } from '@/domain/impls/ChatRoom'
import { activateGlobalRelay } from '@/domain/impls/VirtualRoom'
import { consentKey } from '@/domain/unified/channel'
import { GLOBAL_LOBBY_ROOM_ID, type RoomId } from '@/utils/roomRouting'

export default function RoomConnection({ room, active, show }: { room: RoomId; active: boolean; show: boolean }) {
  const key = consentKey(room)
  const [enabled, setEnabled] = useState(false)
  const useRelay = room === GLOBAL_LOBBY_ROOM_ID ? activateGlobalRelay : activateWebsiteRelay

  useEffect(() => {
    if (!active) return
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
        if (current && !changed) setEnabled(false)
      }
    })()
    return () => {
      current = false
      browser.storage.onChanged.removeListener(onChanged)
    }
  }, [active, key])

  useEffect(() => {
    if (!active || !enabled) return
    const stop = () => useRelay()
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      void (async () => {
        try {
          const saved = await browser.storage.local.get(key)
          if (saved[key] === true) useRelay(room)
        } catch {
          // Keep the direct connection when the browser cannot read consent.
        }
      })()
    }
    useRelay(room)
    window.addEventListener('pagehide', stop)
    window.addEventListener('pageshow', restore)
    return () => {
      stop()
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('pageshow', restore)
    }
  }, [active, enabled, key, room, useRelay])

  if (!show) return null
  return (
    <section
      aria-label="Connection privacy"
      className="space-y-2 border-b border-slate-200 px-4 py-2 text-sm dark:border-slate-700"
    >
      <p className="text-xs text-slate-600 dark:text-slate-300">
        {enabled ? 'Connection fallback is allowed in this room.' : 'This room uses direct connections.'}
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={(event) => {
          if (event.nativeEvent.isTrusted) void messenger.sendMessage(EVENT.ROOM_FALLBACK_OPTIONS, room).catch(() => {})
        }}
      >
        Manage connection fallback
      </Button>
    </section>
  )
}
