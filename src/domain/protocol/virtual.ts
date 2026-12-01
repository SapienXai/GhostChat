import * as v from 'valibot'
import { safePeerAvatar, sharedSiteInfo } from '../../utils/sharedSiteInfo'
import type { AtUser, MessageFromInfo, MessageReply, MessageUser } from '../MessageList'
import type { SiteInfo } from '../../utils/getSiteInfo'
import { Avatar, Body, Identifier, Index, Timestamp } from './limits'

export enum SendType {
  SyncUser = 'SyncUser',
  SyncStats = 'SyncStats',
  GlobalText = 'GlobalText',
  SyncGlobalHistory = 'SyncGlobalHistory'
}

export interface FromInfo extends SiteInfo {
  peerId: string
}

export interface SyncUserMessage extends MessageUser {
  type: SendType.SyncUser
  id: string
  peerId: string
  joinTime: number
  sendTime: number
  fromInfo: FromInfo
}

export interface SiteStatPayload {
  origin: string
  hostname: string
  title: string
  icon: string
  description: string
  messages24h: number
  activeUsers: number
  lastActivityAt: number
}

export interface SyncStatsMessage extends MessageUser {
  type: SendType.SyncStats
  id: string
  peerId: string
  sendTime: number
  stats: SiteStatPayload
}

export interface GlobalTextMessage extends MessageUser {
  type: SendType.GlobalText
  id: string
  peerId: string
  sendTime: number
  body: string
  atUsers: AtUser[]
  reply?: MessageReply
  fromInfo: MessageFromInfo
  originRoomId?: string
}

export interface GlobalTextInput {
  allowRelay?: boolean
  id: string
  sendTime: number
  body: string
  atUsers: AtUser[]
  reply?: MessageReply
  fromInfo?: MessageFromInfo
}

export interface SyncGlobalHistoryMessage extends MessageUser {
  type: SendType.SyncGlobalHistory
  id: string
  peerId: string
  sendTime: number
  messages: GlobalTextMessage[]
}

export interface SitePeerSnapshot extends SiteStatPayload {
  peerId: string
  sendTime: number
}

export interface SiteStats extends SiteStatPayload {
  reporters: number
  updatedAt: number
}

export type RoomMessage = SyncUserMessage | SyncStatsMessage | GlobalTextMessage | SyncGlobalHistoryMessage

export type RoomUser = MessageUser & { peerIds: string[]; fromInfos: FromInfo[]; joinTime: number }

const MessageUserSchema = {
  userId: Identifier,
  username: v.optional(v.pipe(v.string(), v.maxLength(60)), 'Unknown'),
  userAvatar: v.optional(Avatar, '')
}

const FromInfoSchema = {
  peerId: Identifier,
  host: v.pipe(v.string(), v.maxLength(270)),
  hostname: v.pipe(v.string(), v.maxLength(255)),
  href: v.pipe(v.string(), v.maxLength(2048)),
  origin: v.pipe(v.string(), v.maxLength(2048)),
  title: v.pipe(v.string(), v.maxLength(255)),
  icon: v.pipe(v.string(), v.maxLength(2048)),
  description: v.pipe(v.string(), v.maxLength(512))
}

const SiteStatPayloadSchema = {
  origin: v.pipe(v.string(), v.maxLength(2048)),
  hostname: v.pipe(v.string(), v.maxLength(255)),
  title: v.pipe(v.string(), v.maxLength(255)),
  icon: v.pipe(v.string(), v.maxLength(2048)),
  description: v.pipe(v.string(), v.maxLength(512)),
  messages24h: v.pipe(Index, v.maxValue(10_000)),
  activeUsers: v.pipe(Index, v.maxValue(1_000)),
  lastActivityAt: Timestamp
}

const AtUserSchema = {
  positions: v.pipe(v.array(v.tuple([Index, Index])), v.maxLength(100)),
  ...MessageUserSchema
}

const MessageFromInfoSchema = {
  href: v.pipe(v.string(), v.maxLength(2048)),
  hostname: v.pipe(v.string(), v.maxLength(255)),
  origin: v.pipe(v.string(), v.maxLength(2048)),
  title: v.pipe(v.string(), v.maxLength(255))
}

const MessageReplySchema = {
  id: Identifier,
  body: Body,
  ...MessageUserSchema
}

const RoomMessageSchema = v.variant('type', [
  v.object({
    type: v.literal(SendType.SyncUser),
    id: Identifier,
    peerId: Identifier,
    joinTime: Timestamp,
    sendTime: Timestamp,
    fromInfo: v.object(FromInfoSchema),
    ...MessageUserSchema
  }),
  v.object({
    type: v.literal(SendType.SyncStats),
    id: Identifier,
    peerId: Identifier,
    sendTime: Timestamp,
    stats: v.object(SiteStatPayloadSchema),
    ...MessageUserSchema
  }),
  v.object({
    type: v.literal(SendType.GlobalText),
    id: Identifier,
    peerId: Identifier,
    sendTime: Timestamp,
    body: Body,
    atUsers: v.optional(v.pipe(v.array(v.object(AtUserSchema)), v.maxLength(30)), []),
    reply: v.optional(v.object(MessageReplySchema)),
    fromInfo: v.object(MessageFromInfoSchema),
    originRoomId: v.optional(v.pipe(v.string(), v.maxLength(280))),
    ...MessageUserSchema
  }),
  v.object({
    type: v.literal(SendType.SyncGlobalHistory),
    id: Identifier,
    peerId: Identifier,
    sendTime: Timestamp,
    messages: v.pipe(
      v.array(
        v.object({
          type: v.literal(SendType.GlobalText),
          id: Identifier,
          peerId: Identifier,
          sendTime: Timestamp,
          body: Body,
          atUsers: v.optional(v.pipe(v.array(v.object(AtUserSchema)), v.maxLength(30)), []),
          reply: v.optional(v.object(MessageReplySchema)),
          fromInfo: v.object(MessageFromInfoSchema),
          originRoomId: v.optional(v.pipe(v.string(), v.maxLength(280))),
          ...MessageUserSchema
        })
      ),
      v.maxLength(64)
    ),
    ...MessageUserSchema
  })
])

export function parseVirtualMessage(value: unknown): RoomMessage | null {
  const result = v.safeParse(RoomMessageSchema, value, { abortEarly: true })
  if (!result.success) return null
  const message = result.output
  switch (message.type) {
    case SendType.SyncUser:
      return { ...message, fromInfo: { ...sharedSiteInfo(message.fromInfo.origin), peerId: message.peerId } }
    case SendType.SyncStats: {
      const info = sharedSiteInfo(message.stats.origin)
      if (
        !info.origin ||
        Date.now() - message.sendTime > 90 * 60_000 ||
        message.stats.lastActivityAt > message.sendTime
      )
        return null
      return {
        ...message,
        stats: {
          ...message.stats,
          origin: info.origin,
          hostname: info.hostname,
          title: info.title,
          icon: '',
          description: ''
        }
      }
    }
    case SendType.GlobalText:
      return { ...message, fromInfo: sharedSiteInfo(message.fromInfo.origin) }
    case SendType.SyncGlobalHistory:
      return {
        ...message,
        messages: message.messages.map((item) => ({
          ...item,
          userAvatar: safePeerAvatar(item.userAvatar),
          fromInfo: sharedSiteInfo(item.fromInfo.origin)
        }))
      }
  }
}
