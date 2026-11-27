import { ChatRoomExtern } from '@/domain/externs/ChatRoom'
import type { ChatRoom, RoomScope } from '@/domain/externs/ChatRoom'
import { parseChatMessage } from '@/domain/protocol/chat'
import { GLOBAL_LOBBY_ROOM_ID, getCurrentDomainRoomId, toTransportRoomId } from '@/utils/roomRouting'
import Peer from './Peer'
import { RoomTransport } from './RoomTransport'

let scope: RoomScope = 'local'
let localRoomId: string = toTransportRoomId(getCurrentDomainRoomId())
const globalRoomId = toTransportRoomId(GLOBAL_LOBBY_ROOM_ID)
const roomId = () => (scope === 'global' ? globalRoomId : localRoomId)
const transport = new RoomTransport(Peer.getInstance(), roomId, parseChatMessage)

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
    transport.leaveRoom()
    scope = next
  },
  setLocalRoomId(next) {
    if (next === localRoomId) return
    localRoomId = next
    if (scope === 'local') transport.switchRoom()
  },
  joinRoom: transport.joinRoom,
  leaveRoom: transport.leaveRoom,
  sendMessage: transport.sendMessage,
  onDelivery: transport.onDelivery,
  onMessage: transport.onMessage,
  onStatus: transport.onStatus,
  onReady: transport.onReady,
  onJoinRoom: transport.onJoinRoom,
  onLeaveRoom: transport.onLeaveRoom,
  onError: transport.onError
}

export const ChatRoomImpl = ChatRoomExtern.impl(chatRoom)
