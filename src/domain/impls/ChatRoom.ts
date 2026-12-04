import { ChatRoomExtern } from '@/domain/externs/ChatRoom'
import type { ChatRoom, RoomScope } from '@/domain/externs/ChatRoom'
import { parseChatMessage, SendType, type RoomMessage } from '@/domain/protocol/chat'
import { GLOBAL_LOBBY_ROOM_ID, getCurrentDomainRoomId, toTransportRoomId } from '@/utils/roomRouting'
import { isRelayUserId, relayUserId } from '../unified/channel'
import { UnifiedRoom } from '../unified/UnifiedRoom'
import Peer from './Peer'
import { RoomTransport } from './RoomTransport'

let scope: RoomScope = 'local'
let localRoomId: string = toTransportRoomId(getCurrentDomainRoomId())
const globalRoomId = toTransportRoomId(GLOBAL_LOBBY_ROOM_ID)
const roomId = () => (scope === 'global' ? globalRoomId : localRoomId)
const transport = new RoomTransport(Peer.getInstance(), roomId, (value) => {
  const packet = parseChatMessage(value)
  return packet && !isRelayUserId(packet.userId) ? packet : null
})
const unified = new UnifiedRoom<RoomMessage>(transport, roomId, ({ id, key, name, avatar, body }) => {
  const base = {
    id,
    peerId: key,
    userId: relayUserId(key),
    username: name,
    userAvatar: avatar ?? '',
    sendTime: Date.now()
  }
  return body === undefined
    ? { ...base, type: SendType.SyncUser, joinTime: base.sendTime, lastMessageTime: base.sendTime }
    : { ...base, type: SendType.Text, body, atUsers: [] }
})

export const activateWebsiteRelay = unified.setRelayRoom
export const getWebsiteDiagnostics = unified.diagnostics

const chatRoom: ChatRoom = {
  get peerId() {
    return transport.peerId
  },
  get roomId() {
    return roomId()
  },
  get scope() {
    return scope
  },
  setScope(next) {
    if (next === scope) return
    // The domain issues the next join after applying its new scope.
    unified.reset()
    transport.leaveRoom()
    scope = next
  },
  setLocalRoomId(next) {
    if (next === localRoomId) return
    unified.reset()
    localRoomId = next
    if (scope === 'local') transport.switchRoom()
  },
  joinRoom: transport.joinRoom,
  leaveRoom: () => {
    unified.reset()
    transport.leaveRoom()
  },
  sendMessage: unified.sendMessage,
  onDelivery: unified.onDelivery,
  onMessage: unified.onMessage,
  onStatus: unified.onStatus,
  onReady: unified.onReady,
  onJoinRoom: transport.onJoinRoom,
  onLeaveRoom: unified.onLeaveRoom,
  onError: transport.onError
}

export const ChatRoomImpl = ChatRoomExtern.impl(chatRoom)
