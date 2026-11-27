import * as v from 'valibot'
import { safePeerAvatar, sharedSiteInfo } from '../../utils/sharedSiteInfo'
import { MessageType } from '../protocol/messageType'
import type { AtUser, MessageFromInfo, MessageReply, MessageUser, NormalMessage } from '../MessageList'
import { Avatar, Body, Identifier, Index, Timestamp } from './limits'

export enum SendType {
  Like = 'Like',
  Hate = 'Hate',
  Text = 'Text',
  SyncUser = 'SyncUser',
  SyncHistory = 'SyncHistory',
  Typing = 'Typing',
  Away = 'Away'
}

export interface SyncUserMessage extends MessageUser {
  type: SendType.SyncUser
  id: string
  peerId: string
  joinTime: number
  sendTime: number
  lastMessageTime: number
}

export interface SyncHistoryMessage extends MessageUser {
  type: SendType.SyncHistory
  sendTime: number
  id: string
  messages: NormalMessage[]
}

export interface LikeMessage extends MessageUser {
  operationId?: string
  type: SendType.Like
  sendTime: number
  id: string
}

export interface HateMessage extends MessageUser {
  operationId?: string
  type: SendType.Hate
  sendTime: number
  id: string
}

export interface TextMessage extends MessageUser {
  type: SendType.Text
  id: string
  peerId?: string
  body: string
  sendTime: number
  atUsers: AtUser[]
  reply?: MessageReply
  fromInfo?: MessageFromInfo
}

export interface TypingMessage extends MessageUser {
  type: SendType.Typing
  id: string
  sendTime: number
  isTyping: boolean
}

export interface AwayMessage extends MessageUser {
  type: SendType.Away
  id: string
  sendTime: number
  isAway: boolean
}

export type RoomMessage =
  | SyncUserMessage
  | SyncHistoryMessage
  | LikeMessage
  | HateMessage
  | TextMessage
  | TypingMessage
  | AwayMessage

export type RoomUser = MessageUser & { peerIds: string[]; joinTime: number }
export type ChatConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error'

const MessageUserSchema = {
  userId: Identifier,
  username: v.optional(v.pipe(v.string(), v.maxLength(60)), 'Unknown'),
  userAvatar: v.optional(Avatar, '')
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

const NormalMessageSchema = {
  id: Identifier,
  peerId: v.optional(Identifier),
  type: v.literal(MessageType.Normal),
  localRoomId: v.optional(v.pipe(v.string(), v.maxLength(280))),
  body: Body,
  sendTime: Timestamp,
  receiveTime: Timestamp,
  likeUsers: v.optional(v.pipe(v.array(v.object(MessageUserSchema)), v.maxLength(100)), []),
  hateUsers: v.optional(v.pipe(v.array(v.object(MessageUserSchema)), v.maxLength(100)), []),
  atUsers: v.optional(v.pipe(v.array(v.object(AtUserSchema)), v.maxLength(30)), []),
  reply: v.optional(v.object(MessageReplySchema)),
  fromInfo: v.optional(v.object(MessageFromInfoSchema)),
  ...MessageUserSchema
}

const RoomMessageSchema = v.variant('type', [
  v.object({
    type: v.literal(SendType.Text),
    id: Identifier,
    peerId: v.optional(Identifier),
    body: Body,
    sendTime: Timestamp,
    atUsers: v.optional(v.pipe(v.array(v.object(AtUserSchema)), v.maxLength(30)), []),
    reply: v.optional(v.object(MessageReplySchema)),
    fromInfo: v.optional(v.object(MessageFromInfoSchema)),
    ...MessageUserSchema
  }),
  v.object({
    type: v.literal(SendType.Like),
    operationId: v.optional(Identifier),
    id: Identifier,
    sendTime: Timestamp,
    ...MessageUserSchema
  }),
  v.object({
    type: v.literal(SendType.Hate),
    operationId: v.optional(Identifier),
    id: Identifier,
    sendTime: Timestamp,
    ...MessageUserSchema
  }),
  v.object({
    type: v.literal(SendType.SyncUser),
    id: Identifier,
    peerId: Identifier,
    joinTime: Timestamp,
    sendTime: Timestamp,
    lastMessageTime: Timestamp,
    ...MessageUserSchema
  }),
  v.object({
    type: v.literal(SendType.SyncHistory),
    id: Identifier,
    sendTime: Timestamp,
    messages: v.pipe(v.array(v.object(NormalMessageSchema)), v.maxLength(64)),
    ...MessageUserSchema
  }),
  v.object({
    type: v.literal(SendType.Typing),
    id: Identifier,
    sendTime: Timestamp,
    isTyping: v.boolean(),
    ...MessageUserSchema
  }),
  v.object({
    type: v.literal(SendType.Away),
    id: Identifier,
    sendTime: Timestamp,
    isAway: v.boolean(),
    ...MessageUserSchema
  })
])

export function parseChatMessage(value: unknown): RoomMessage | null {
  const result = v.safeParse(RoomMessageSchema, value, { abortEarly: true })
  if (!result.success) return null
  const message = result.output
  if (message.type === SendType.SyncHistory) {
    return {
      ...message,
      messages: message.messages.map((entry) => ({
        ...entry,
        userAvatar: safePeerAvatar(entry.userAvatar),
        likeUsers: [],
        hateUsers: []
      }))
    }
  }
  if (message.type === SendType.Text && message.fromInfo) {
    return { ...message, fromInfo: sharedSiteInfo(message.fromInfo.origin) }
  }
  return message
}

const StoredMessageSchema = v.variant('type', [
  v.object({
    ...NormalMessageSchema,
    roomScope: v.optional(v.picklist(['local', 'global'])),
    delivery: v.optional(v.picklist(['sending', 'acknowledged', 'local', 'unconfirmed']))
  }),
  v.object({
    type: v.literal(MessageType.Prompt),
    id: Identifier,
    body: Body,
    receiveTime: Timestamp,
    sendTime: Timestamp,
    localRoomId: v.optional(v.pipe(v.string(), v.maxLength(280))),
    ...MessageUserSchema
  })
])

export function parseStoredLocalMessage(value: unknown) {
  return v.safeParse(StoredMessageSchema, value, { abortEarly: true })
}
