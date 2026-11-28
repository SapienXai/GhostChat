import { keys, get as getLegacyEntry } from 'idb-keyval'
import { browser } from 'wxt/browser'
import { defer, firstValueFrom, timeout } from 'rxjs'
import { LocalStorageExtern, IndexDBStorageExtern, BrowserSyncStorageExtern } from '@/domain/externs/Storage'
import type { StorageValue } from '@/domain/externs/Storage'
import {
  APP_STATUS_STORAGE_KEY,
  GLOBAL_MESSAGE_LIST_STORAGE_KEY,
  MESSAGE_LIST_STORAGE_KEY,
  STORAGE_NAME,
  USER_INFO_STORAGE_KEY
} from '@/constants/config'
import { EVENT } from '@/constants/event'
import { messenger } from '@/messenger'
import type { Message } from '../MessageList'
import type { HistoryKey, HistoryRequest } from './historyStore'
import { historyLimit, historyRevisionKey, isHistoryKey, legacyEntries } from './historyStore'

const legacyKeyPattern = /^GHOST_CHAT_\d+\.\d+\.\d+(?::){1,2}/

function checkedKey<T extends StorageValue>(value: unknown): T | null {
  return (value ?? null) as T | null
}

export const LocalStorageImpl = LocalStorageExtern.impl({
  name: STORAGE_NAME,
  async get<T extends StorageValue>(key: string) {
    const scopedKey = `${STORAGE_NAME}:${location.origin}:${key}`
    const saved = (await browser.storage.local.get(scopedKey))[scopedKey]
    if (saved !== undefined || key !== APP_STATUS_STORAGE_KEY) return checkedKey<T>(saved)
    try {
      const legacy = Object.keys(window.localStorage)
        .filter((name) => legacyKeyPattern.test(name) && name.endsWith(':' + key))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      for (const legacyKey of legacy) {
        const item = JSON.parse(window.localStorage.getItem(legacyKey) ?? 'null')
        if (
          item &&
          typeof item.open === 'boolean' &&
          Number.isSafeInteger(item.unread) &&
          item.unread >= 0 &&
          Number.isFinite(item.position?.x) &&
          Number.isFinite(item.position?.y)
        ) {
          await browser.storage.local.set({ [scopedKey]: item })
          return checkedKey<T>(item)
        }
      }
    } catch {
      /* Legacy page storage may be disabled or corrupt. */
    }
    return null
  },
  async set(key, value) {
    await browser.storage.local.set({ [`${STORAGE_NAME}:${location.origin}:${key}`]: value })
  },
  async remove(key) {
    await browser.storage.local.remove(`${STORAGE_NAME}:${location.origin}:${key}`)
  },
  async clear() {
    await browser.storage.local.remove(`${STORAGE_NAME}:${location.origin}:${APP_STATUS_STORAGE_KEY}`)
  },
  async watch(callback) {
    const scopedKey = `${STORAGE_NAME}:${location.origin}:${APP_STATUS_STORAGE_KEY}`
    const listener = (changes: Record<string, unknown>) => {
      if (Object.hasOwn(changes, scopedKey)) callback()
    }
    browser.storage.local.onChanged.addListener(listener)
    return async () => browser.storage.local.onChanged.removeListener(listener)
  },
  unwatch: async () => {}
})

const committed = new Map<HistoryKey, Map<string, Message>>()
const bootstraps = new Map<HistoryKey, Promise<Message[]>>()

function requestHistory(request: HistoryRequest) {
  // A suspended or replaced background can leave the caller waiting. Retried
  // transactions are safe even if an earlier request committed after this deadline.
  return firstValueFrom(defer(() => messenger.sendMessage(EVENT.HISTORY_STORAGE, request)).pipe(timeout(8_000)))
}

async function historyFor(key: HistoryKey) {
  const current = await requestHistory({ key, action: 'get' })
  if (current?.migrated) return current.entries
  const entries: Message[] = []
  try {
    const matching = (await keys())
      .filter(
        (value): value is string =>
          typeof value === 'string' && legacyKeyPattern.test(value) && value.endsWith(':' + key)
      )
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    const seen = new Set<string>()
    for (const legacyKey of matching) {
      for (const item of legacyEntries(await getLegacyEntry(legacyKey), key)) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        entries.push(item)
      }
    }
  } catch (error) {
    if (error instanceof DOMException && ['SecurityError', 'NotAllowedError'].includes(error.name)) {
      return current?.entries ?? []
    }
    throw error
  }
  entries.sort((a, b) => a.sendTime - b.sendTime || a.id.localeCompare(b.id))
  const migrated = await requestHistory({
    key,
    action: 'migrate',
    entries: entries.slice(-historyLimit(key))
  })
  if (!migrated?.migrated) throw new Error('History migration did not complete')
  return migrated.entries
}

function bootstrap(key: HistoryKey) {
  let load = bootstraps.get(key)
  if (!load) {
    load = firstValueFrom(defer(() => historyFor(key)).pipe(timeout(22_000))).then((items) => {
      committed.set(key, new Map(items.map((item) => [item.id, item])))
      return items
    })
    bootstraps.set(key, load)
    void load.catch(() => {
      bootstraps.delete(key)
    })
  }
  return load
}

export const IndexDBStorageImpl = IndexDBStorageExtern.impl({
  name: STORAGE_NAME,
  async get<T extends StorageValue>(key: string) {
    if (!isHistoryKey(key)) return null
    const load = bootstraps.get(key)
    if (!load) return checkedKey<T>(await bootstrap(key))
    await load
    const latest = await requestHistory({ key, action: 'get' })
    const entries = latest?.entries ?? []
    const known = committed.get(key)
    for (const item of entries) if (!known?.has(item.id)) known?.set(item.id, item)
    return checkedKey<T>(entries)
  },
  async set(key, value) {
    if (!isHistoryKey(key) || !Array.isArray(value)) return
    await bootstrap(key)
    const known = committed.get(key)!
    const entries = (value as Message[]).filter((item) => JSON.stringify(known.get(item.id)) !== JSON.stringify(item))
    if (!entries.length) return
    // Keep the observed reaction list so the writer can apply a delta in the same transaction.
    const base = entries.flatMap((item) => {
      const prior = known.get(item.id)
      if (prior?.type !== 'normal') return []
      return [{ ...prior, body: '', reply: undefined, fromInfo: undefined, atUsers: [] }]
    })
    const merged = await requestHistory({ key, action: 'merge', entries, base })
    if (!merged) throw new Error('History write did not complete')
    for (const item of entries) known.set(item.id, item)
    const live = new Set(value.map((item) => item.id))
    for (const id of known.keys()) if (!live.has(id)) known.delete(id)
  },
  async remove() {
    throw new Error('History deletion is unavailable')
  },
  async clear() {
    throw new Error('History deletion is unavailable')
  },
  async watch(callback) {
    const keys = [MESSAGE_LIST_STORAGE_KEY, GLOBAL_MESSAGE_LIST_STORAGE_KEY].map((key) =>
      historyRevisionKey(location.origin, key)
    )
    const listener = (changes: Record<string, unknown>) => {
      if (keys.some((key) => Object.hasOwn(changes, key))) callback()
    }
    browser.storage.local.onChanged.addListener(listener)
    return async () => browser.storage.local.onChanged.removeListener(listener)
  },
  async unwatch() {}
})

export const BrowserSyncStorageImpl = BrowserSyncStorageExtern.impl({
  name: STORAGE_NAME,
  async get<T extends StorageValue>(key: string) {
    const value = (await browser.storage.sync.get(key))[key]
    if (typeof value === 'string') {
      try {
        return checkedKey<T>(JSON.parse(value))
      } catch {
        return null
      }
    }
    return checkedKey<T>(value)
  },
  async set(key, value) {
    await browser.storage.sync.set({ [key]: value })
  },
  async remove(key) {
    await browser.storage.sync.remove(key)
  },
  async clear() {
    await browser.storage.sync.clear()
  },
  async watch(callback) {
    const listener = (changes: Record<string, unknown>) => {
      if (Object.hasOwn(changes, USER_INFO_STORAGE_KEY)) callback()
    }
    browser.storage.sync.onChanged.addListener(listener)
    return async () => browser.storage.sync.onChanged.removeListener(listener)
  },
  async unwatch() {}
})
