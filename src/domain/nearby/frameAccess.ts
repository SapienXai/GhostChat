import { browser, type Browser } from 'wxt/browser'
import { EVENT } from '@/constants/event'
import { messenger } from '@/messenger'
import { parseWebUrl } from '@/utils/sharedSiteInfo'

const grantKey = (tabId: number) => `ghostchat.nearby.frame.${tabId}`
type Grant = { token: string; expires: number; frameId?: number; documentId?: string }

function isNearbyPage(sender: Browser.runtime.MessageSender | undefined, page: '/nearby.html' | '/nearby-widget.html') {
  return sender?.id === browser.runtime.id && sender.url?.split('#', 1)[0] === browser.runtime.getURL(page)
}

export function installNearbyFrameAccess() {
  async function authorize(sender: Browser.runtime.MessageSender | undefined, token: unknown) {
    const tabId = sender?.tab?.id
    const frameId = sender?.frameId
    if (
      !isNearbyPage(sender, '/nearby-widget.html') ||
      tabId === undefined ||
      !frameId ||
      typeof token !== 'string' ||
      token.length !== 36
    )
      return false
    const key = grantKey(tabId)
    const grant = (await browser.storage.session.get(key))[key] as Grant | undefined
    if (!grant || grant.token !== token) return false
    if (grant.frameId !== undefined) return grant.frameId === frameId && grant.documentId === sender?.documentId
    if (Date.now() > grant.expires) return false
    await browser.storage.session.set({ [key]: { ...grant, frameId, documentId: sender?.documentId } })
    return true
  }

  messenger.onMessage(EVENT.NEARBY_FRAME_CREATE, async ({ sender }) => {
    const tabId = sender.tab?.id
    if (sender.id !== browser.runtime.id || sender.frameId !== 0 || tabId === undefined || !parseWebUrl(sender.url))
      return null
    // Session storage is limited to extension-owned contexts and survives a background restart.
    const grant: Grant = { token: crypto.randomUUID(), expires: Date.now() + 30_000 }
    await browser.storage.session.set({ [grantKey(tabId)]: grant })
    return grant.token
  })

  messenger.onMessage(EVENT.NEARBY_FRAME_AUTH, ({ data, sender }) => authorize(sender, data))
  browser.tabs.onRemoved.addListener((id) => void browser.storage.session.remove(grantKey(id)).catch(() => {}))
  return async (sender: Browser.runtime.MessageSender | undefined, token?: string) =>
    sender?.frameId === 0
      ? sender.tab?.id !== undefined && isNearbyPage(sender, '/nearby.html') && token === undefined
      : authorize(sender, token)
}
