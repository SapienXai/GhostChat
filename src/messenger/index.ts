import type { EVENT } from '@/constants/event'
import { defineExtensionMessaging } from '@webext-core/messaging'
import type { TextMessage } from '@/domain/ChatRoom'

import type { HistoryRequest } from '@/domain/impls/historyStore'
import type { Message } from '@/domain/MessageList'

interface ProtocolMap {
  [EVENT.HISTORY_STORAGE]: (request: HistoryRequest) => { entries: Message[]; migrated: boolean } | undefined
  [EVENT.OPTIONS_PAGE_OPEN]: () => void
  [EVENT.NOTIFICATION_PUSH]: (message: TextMessage) => void
  [EVENT.NOTIFICATION_CLEAR]: (id: string) => void
}

export const messenger = defineExtensionMessaging<ProtocolMap>()
