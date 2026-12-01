import { createStore, get, update } from 'idb-keyval'
import type { Message, MessageUser } from '../MessageList'
import { parseStoredLocalMessage } from '../protocol/chat'
import { sharedSiteInfo, safePeerAvatar } from '../../utils/sharedSiteInfo'
import { canonicalStoredRoomId } from '../../utils/roomRouting'
import { GLOBAL_MESSAGE_LIST_STORAGE_KEY, MESSAGE_LIST_STORAGE_KEY } from '../../constants/config'

export type HistoryKey = typeof GLOBAL_MESSAGE_LIST_STORAGE_KEY | typeof MESSAGE_LIST_STORAGE_KEY
export type HistoryRequest =
  | { key: HistoryKey; action: 'get' }
  | { key: HistoryKey; action: 'migrate'; entries: unknown }
  | { key: HistoryKey; action: 'merge'; entries: unknown; base?: unknown }

const HISTORY_SCHEMA_VERSION = 1
const HISTORY_BYTE_BUDGET = 16 * 1024 * 1024
const LOCAL_HISTORY_LIMIT = 5000
const GLOBAL_HISTORY_LIMIT = 500
const encoder = new TextEncoder()
type HistoryRecord = { version: number; entries: Message[]; migrated: boolean }

export function historyRevisionKey(origin: string, key: HistoryKey) {
  return `GHOST_CHAT:history-revision:${origin}:${key}`
}

export function isHistoryKey(key: unknown): key is HistoryKey {
  return key === MESSAGE_LIST_STORAGE_KEY || key === GLOBAL_MESSAGE_LIST_STORAGE_KEY
}

export function historyLimit(key: HistoryKey) {
  return key === GLOBAL_MESSAGE_LIST_STORAGE_KEY ? GLOBAL_HISTORY_LIMIT : LOCAL_HISTORY_LIMIT
}

function normalizeHistory(entries: unknown, limit: number): Message[] {
  if (typeof entries === 'string' && entries.length <= HISTORY_BYTE_BUDGET) {
    try {
      entries = JSON.parse(entries)
    } catch {
      return []
    }
  }
  if (!Array.isArray(entries)) return []
  const normalized: Message[] = []
  for (const entry of entries.slice(-limit)) {
    const fromInfo = entry?.fromInfo
    const candidate =
      fromInfo && typeof fromInfo === 'object'
        ? { ...entry, fromInfo: sharedSiteInfo(typeof fromInfo.origin === 'string' ? fromInfo.origin : undefined) }
        : entry
    const parsed = parseStoredLocalMessage(candidate)
    if (!parsed.success) continue
    const item = parsed.output
    if (item.type === 'normal' && item.delivery === 'sending') item.delivery = 'unconfirmed'
    item.userAvatar = safePeerAvatar(item.userAvatar)
    if ('fromInfo' in item && item.fromInfo) item.fromInfo = sharedSiteInfo(item.fromInfo.origin)
    normalized.push(item)
  }
  return normalized
}

export function legacyEntries(entries: unknown, key: HistoryKey) {
  return normalizeHistory(entries, historyLimit(key))
}

function mergeReactions(current: MessageUser[], before: MessageUser[], after: MessageUser[]) {
  const priorIds = new Set(before.map((user) => user.userId))
  const nextIds = new Set(after.map((user) => user.userId))
  const users = new Map(current.map((user) => [user.userId, user]))
  for (const id of priorIds) if (!nextIds.has(id)) users.delete(id)
  for (const user of after) if (!priorIds.has(user.userId)) users.set(user.userId, user)
  return [...users.values()].slice(-100)
}

export function mergeHistory(
  previous: Message[],
  entries: Message[],
  limit: number,
  migrate: boolean,
  base: Message[] = []
) {
  const baselines = new Map(base.map((item) => [item.id, item]))
  const merged = new Map(previous.map((item) => [item.id, item]))
  for (const item of entries) {
    const existing = merged.get(item.id)
    const baseline = baselines.get(item.id)
    if (!existing) merged.set(item.id, item)
    else if (
      !migrate &&
      existing.type === 'normal' &&
      item.type === 'normal' &&
      existing.userId === item.userId &&
      canonicalStoredRoomId(existing.localRoomId) === canonicalStoredRoomId(item.localRoomId)
    ) {
      merged.set(item.id, {
        ...existing,
        likeUsers:
          baseline?.type === 'normal'
            ? mergeReactions(existing.likeUsers, baseline.likeUsers, item.likeUsers)
            : existing.likeUsers,
        hateUsers:
          baseline?.type === 'normal'
            ? mergeReactions(existing.hateUsers, baseline.hateUsers, item.hateUsers)
            : existing.hateUsers,
        delivery: existing.delivery === 'acknowledged' ? existing.delivery : (item.delivery ?? existing.delivery)
      })
    }
  }

  const sorted = [...merged.values()].sort((a, b) => b.sendTime - a.sendTime || a.id.localeCompare(b.id))
  const retained: Message[] = []
  let bytes = 0
  for (const item of sorted) {
    bytes += encoder.encode(JSON.stringify(item)).length
    if (bytes > HISTORY_BYTE_BUDGET || retained.length === limit) break
    retained.push(item)
  }
  return retained.reverse()
}

function projectRooms(record: HistoryRecord | undefined, key: HistoryKey) {
  if (!record || key !== MESSAGE_LIST_STORAGE_KEY) return record
  // Project legacy IDs in the original origin bucket and retain the on-disk IDs for rollback.
  const entries = record.entries.map((item) => {
    const roomId = canonicalStoredRoomId(item.localRoomId)
    return roomId === item.localRoomId ? item : { ...item, localRoomId: roomId }
  })
  return { ...record, entries }
}

export function createHistoryStore() {
  const store = createStore('ghostchat', 'history-v1')
  return async (origin: string, request: HistoryRequest): Promise<HistoryRecord | undefined> => {
    if (!isHistoryKey(request.key)) throw new Error('Invalid history key')
    const key = `${origin}:${request.key}`
    if (request.action === 'get') return projectRooms(await get<HistoryRecord>(key, store), request.key)
    const limit = historyLimit(request.key)
    const entries = normalizeHistory(request.entries, limit)
    const base = request.action === 'merge' ? normalizeHistory(request.base, limit) : []
    let result: HistoryRecord | undefined
    await update<HistoryRecord>(
      key,
      (current) => {
        if (current && current.version !== HISTORY_SCHEMA_VERSION) throw new Error('Unsupported history schema')
        if (current?.migrated && request.action === 'migrate') {
          result = current
        } else {
          result = {
            version: HISTORY_SCHEMA_VERSION,
            entries: mergeHistory(current?.entries ?? [], entries, limit, request.action === 'migrate', base),
            migrated: current?.migrated === true || request.action === 'migrate'
          }
        }
        return result
      },
      store
    )
    return projectRooms(result, request.key)
  }
}
