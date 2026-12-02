import { useEffect, useRef, useState } from 'react'
import { browser } from 'wxt/browser'
import { Button } from '@/components/ui/button'
import { EVENT } from '@/constants/event'
import { NEARBY_FRAME_READY } from '@/domain/nearby/channel'
import { messenger } from '@/messenger'

export default function NearbyPanel() {
  const host = useRef<HTMLDivElement>(null)
  const shadow = useRef<ShadowRoot>(null)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading')

  useEffect(() => {
    if (!host.current) return
    // Keep the capability-bearing URL out of the page's DOM.
    const root = (shadow.current ??= host.current.attachShadow({ mode: 'closed' }))
    const iframe = document.createElement('iframe')
    iframe.title = 'Nearby chat'
    iframe.referrerPolicy = 'no-referrer'
    iframe.allow = 'geolocation'
    Object.assign(iframe.style, { display: 'block', border: '0', width: '100%', height: '100%' })
    let closed = false
    const extension = browser.runtime.getURL('/').slice(0, -1)
    const timeout = setTimeout(() => setState('unavailable'), 8_000)
    const ready = (event: MessageEvent) => {
      if (event.origin !== extension || event.source !== iframe.contentWindow || event.data !== NEARBY_FRAME_READY)
        return
      clearTimeout(timeout)
      setState('ready')
    }
    window.addEventListener('message', ready)
    void messenger
      .sendMessage(EVENT.NEARBY_FRAME_CREATE, undefined)
      .then((token) => {
        if (closed) return
        if (!token) throw new Error('Nearby frame unavailable')
        iframe.src = `${extension}/nearby-widget.html#widget=${token}`
        root.append(iframe)
      })
      .catch(() => {
        if (!closed) setState('unavailable')
      })
    return () => {
      closed = true
      clearTimeout(timeout)
      window.removeEventListener('message', ready)
      iframe.remove()
    }
  }, [attempt])

  return (
    <>
      <div ref={host} hidden={state !== 'ready'} className="min-h-0 flex-1" />
      {state !== 'ready' && (
        <div
          className="gc-muted grid min-h-0 flex-1 content-center justify-items-center gap-2 px-5 text-center text-sm"
          role="status"
        >
          {state === 'loading' ? (
            'Loading Nearby…'
          ) : (
            <>
              <p>Nearby couldn’t open inside this page.</p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gc-rail-button"
                onClick={() => {
                  setState('loading')
                  setAttempt((count) => count + 1)
                }}
              >
                Try again
              </Button>
            </>
          )}
        </div>
      )}
    </>
  )
}
