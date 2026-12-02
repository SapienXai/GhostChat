import { browser, type Browser } from 'wxt/browser'
import type { installNearbyFrameAccess } from './frameAccess'
import { isRegion } from './region'
import { LOCATION_PAGE, NEARBY_LOCATION_PORT, type LocationResult } from './location'

export function installNearbyLocation(authorize: ReturnType<typeof installNearbyFrameAccess>) {
  type Pending = {
    view: Browser.runtime.Port
    windowId?: number
    timer: ReturnType<typeof setTimeout>
  }
  const pending = new Map<string, Pending>()

  function finish(token: string, result?: LocationResult, closeWindow = true) {
    const request = pending.get(token)
    if (!request) return
    pending.delete(token)
    clearTimeout(request.timer)
    if (closeWindow && request.windowId !== undefined) void browser.windows.remove(request.windowId).catch(() => {})
    if (result) {
      try {
        request.view.postMessage(result)
      } catch {
        // The requesting view can disappear while the permission window is closing.
      }
    }
  }

  browser.windows.onRemoved.addListener((id) => {
    for (const [token, request] of pending) if (request.windowId === id) finish(token, { status: 'cancelled' }, false)
  })

  browser.runtime.onConnect.addListener((view) => {
    if (view.name !== NEARBY_LOCATION_PORT) return
    const sender = view.sender
    const helper =
      sender?.id === browser.runtime.id &&
      sender.frameId === 0 &&
      sender.tab?.id !== undefined &&
      sender.url?.split('#', 1)[0] === browser.runtime.getURL(LOCATION_PAGE)
    if (helper) {
      view.onMessage.addListener((data: { token?: string; result?: LocationResult } | null) => {
        if (typeof data?.token !== 'string' || !pending.has(data.token)) return
        const result = data.result
        if (result?.status === 'located' && isRegion(result.region) && result.region.length === 5) {
          finish(data.token, { status: 'located', region: result.region })
        } else if (result && ['denied', 'unavailable', 'timeout', 'cancelled'].includes(result.status)) {
          finish(data.token, { status: result.status } as LocationResult)
        }
      })
      return
    }

    let closed = false
    let requested = false
    let token: string | undefined
    view.onDisconnect.addListener(() => {
      closed = true
      if (token) finish(token)
    })
    view.onMessage.addListener(async (data: { type?: unknown; frameToken?: string } | null) => {
      if (closed || requested || data?.type !== 'locate') return
      requested = true
      const allowed = await authorize(sender, data.frameToken).catch(() => false)
      if (closed) return
      if (!allowed || pending.size >= 4) {
        view.postMessage({ status: 'unavailable' } satisfies LocationResult)
        return
      }
      const key = crypto.randomUUID()
      token = key
      const request: Pending = { view, timer: setTimeout(() => finish(key, { status: 'timeout' }), 90_000) }
      pending.set(key, request)
      try {
        const popup = await browser.windows.create({
          type: 'popup',
          width: 430,
          height: 340,
          url: browser.runtime.getURL(LOCATION_PAGE) + '#' + key
        })
        if (popup?.id === undefined) {
          finish(key, { status: 'unavailable' })
          return
        }
        if (!pending.has(key)) {
          await browser.windows.remove(popup.id).catch(() => {})
          return
        }
        request.windowId = popup.id
      } catch {
        finish(key, { status: 'unavailable' })
      }
    })
  })
}
