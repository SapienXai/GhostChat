import { EVENT } from '@/constants/event'
import { messenger } from '@/messenger'
import { browser, defineBackground } from '#imports'
import type { Browser } from 'wxt/browser'
import { createHistoryStore, historyRevisionKey, isHistoryKey } from '@/domain/impls/historyStore'
import { parseChatMessage, SendType } from '@/domain/protocol/chat'
import { parseWebUrl } from '@/utils/sharedSiteInfo'
import { installNearby } from '@/domain/nearby/background'
import { installUnifiedRooms } from '@/domain/unified/background'
import { createDomainRoomId, GLOBAL_LOBBY_ROOM_ID, normalizeRoomHostname } from '@/utils/roomRouting'

const notificationPrefix = 'ghostchat-message:'
const notificationID = /^ghostchat-message:(\d+):[a-zA-Z0-9_-]{1,80}$/

export default defineBackground({
  type: 'module',
  main() {
    installUnifiedRooms()
    installNearby()
    const history = createHistoryStore()
    const pendingNotifications = new Set<string>()
    messenger.onMessage(EVENT.HISTORY_STORAGE, async ({ data, sender }) => {
      const url = parseWebUrl(sender.url)
      if (
        sender.id !== browser.runtime.id ||
        !sender.tab ||
        sender.frameId !== 0 ||
        !url ||
        !isHistoryKey(data?.key) ||
        !['get', 'merge', 'migrate'].includes(data.action)
      )
        throw new Error('Invalid history request')
      const saved = await history(url.origin, data)
      if (data.action === 'merge') {
        void browser.storage.local.set({ [historyRevisionKey(url.origin, data.key)]: Date.now() }).catch(() => {})
      }
      return saved ?? null
    })

    messenger.onMessage(EVENT.OPTIONS_PAGE_OPEN, async ({ sender }) => {
      if (sender.id === browser.runtime.id) await browser.runtime.openOptionsPage()
    })

    messenger.onMessage(EVENT.NEARBY_OPEN, async ({ sender }) => {
      if (
        sender.id !== browser.runtime.id ||
        sender.frameId !== 0 ||
        sender.tab?.id === undefined ||
        !parseWebUrl(sender.url)
      )
        return
      const url = browser.runtime.getURL('/nearby.html')
      const nearby = (await browser.tabs.query({ currentWindow: true })).find((tab) => tab.url === url)
      if (nearby?.id !== undefined) await browser.tabs.update(nearby.id, { active: true })
      else await browser.tabs.create({ url })
    })

    messenger.onMessage(EVENT.ROOM_FALLBACK_OPTIONS, async ({ data, sender }) => {
      const url = parseWebUrl(sender.url)
      if (sender.id !== browser.runtime.id || sender.frameId !== 0 || sender.tab?.id === undefined || !url) return
      if (data !== GLOBAL_LOBBY_ROOM_ID && data !== createDomainRoomId(url.hostname)) return
      await browser.tabs.create({
        url: browser.runtime.getURL('/options.html') + '#fallback=' + encodeURIComponent(data)
      })
    })

    messenger.onMessage(EVENT.NOTIFICATION_PUSH, async ({ data, sender }) => {
      const url = parseWebUrl(sender.url)
      const tabId = sender.tab?.id
      if (sender.id !== browser.runtime.id || tabId === undefined || sender.frameId !== 0 || !url) return
      const message = parseChatMessage(data)
      if (message?.type !== SendType.Text || message.body.length > 262144) return

      const [activeTab] = await browser.tabs.query({ active: true, lastFocusedWindow: true })
      if (parseWebUrl(activeTab?.url)?.origin === url.origin && activeTab?.windowId !== undefined) {
        const activeWindow = await browser.windows.get(activeTab.windowId)
        if (activeWindow.focused) return
      }

      if (pendingNotifications.has(message.id)) return
      pendingNotifications.add(message.id)
      try {
        const activeIds = await new Promise<string[]>((resolve) => {
          const { chrome } = globalThis as typeof globalThis & { chrome: typeof Browser }
          chrome.notifications.getAll((items) => resolve(chrome.runtime.lastError ? [] : Object.keys(items)))
        })
        if (activeIds.some((id) => id.startsWith(notificationPrefix) && id.endsWith(`:${message.id}`))) {
          return
        }
        await browser.notifications.create(`${notificationPrefix}${tabId}:${message.id}`, {
          type: 'basic',
          iconUrl: browser.runtime.getURL('/icons/icon-48.png'),
          title: message.username,
          message: message.body.replace(/!\[[^\]]*\]\(data:[^)]+\)/g, '[image]').slice(0, 240),
          contextMessage: normalizeRoomHostname(url.hostname) || url.hostname
        })
      } finally {
        pendingNotifications.delete(message.id)
      }
    })

    messenger.onMessage(EVENT.NOTIFICATION_CLEAR, async ({ data: id, sender }) => {
      if (
        sender.id !== browser.runtime.id ||
        sender.tab?.id === undefined ||
        typeof id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(id)
      )
        return
      await browser.notifications.clear(`${notificationPrefix}${sender.tab.id}:${id}`)
    })

    const toolbarAction = browser.action ?? browser.browserAction
    toolbarAction?.onClicked.addListener(() => {
      void browser.runtime.openOptionsPage()
    })

    browser.notifications.onClicked.addListener(async (id) => {
      const match = notificationID.exec(id)
      if (!match) return
      try {
        const tab = await browser.tabs.update(Number(match[1]), { active: true })
        if (tab?.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true })
      } catch {
        // The original tab has already closed.
      }
    })
  }
})
