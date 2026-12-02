import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { NavigationIcon } from 'lucide-react'
import { browser } from 'wxt/browser'
import { Button } from '@/components/ui/button'
import { NEARBY_LOCATION_PORT, type LocationResult } from '@/domain/nearby/location'
import { regionAt } from '@/domain/nearby/region'
import '@/assets/styles/tailwind.css'

function LocationWindow({ token }: { token: string }) {
  const port = useRef<ReturnType<typeof browser.runtime.connect> | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    const connection = browser.runtime.connect({ name: NEARBY_LOCATION_PORT })
    port.current = connection
    connection.onDisconnect.addListener(() => window.close())
    return () => connection.disconnect()
  }, [])

  function respond(result: LocationResult) {
    port.current?.postMessage({ token, result })
  }

  async function locate() {
    setLoading(true)
    try {
      const request: Parameters<typeof browser.permissions.request>[0] & { data_collection?: ['locationInfo'] } = {
        permissions: ['geolocation']
      }
      if (import.meta.env.FIREFOX) request.data_collection = ['locationInfo']
      const allowed = await browser.permissions.request(request)
      if (!allowed) {
        respond({ status: 'denied' })
        return
      }
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          const region = regionAt(coords.latitude, coords.longitude)
          respond(region ? { status: 'located', region } : { status: 'unavailable' })
        },
        ({ code }) => respond({ status: code === 1 ? 'denied' : code === 3 ? 'timeout' : 'unavailable' }),
        { enableHighAccuracy: false, maximumAge: 0, timeout: 12_000 }
      )
    } catch {
      respond({ status: 'unavailable' })
    }
  }

  return (
    <main className="gc-page min-h-dvh p-6 font-sans">
      <span className="gc-icon-tile mb-4 grid size-10 place-items-center rounded-xl">
        <NavigationIcon className="size-4" aria-hidden="true" />
      </span>
      <h1 className="text-xl font-semibold tracking-tight">Find chats near you</h1>
      <p className="gc-muted mt-2 max-w-[35ch] text-sm leading-relaxed">
        GhostChat checks your approximate area once. Public servers receive area codes when checking activity.
      </p>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          className="gc-primary"
          disabled={loading}
          onClick={(event) => {
            if (event.nativeEvent.isTrusted) void locate()
          }}
        >
          {loading ? 'Finding your area…' : 'Allow location'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="gc-rail-button"
          onClick={() => respond({ status: 'cancelled' })}
        >
          Cancel
        </Button>
      </div>
    </main>
  )
}

const token = window.location.hash.slice(1)
if (window.top === window && /^[\da-f-]{36}$/.test(token)) {
  if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('dark')
  createRoot(document.getElementById('root')!).render(<LocationWindow token={token} />)
}
