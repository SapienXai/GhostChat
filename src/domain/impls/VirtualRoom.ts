import { VirtualRoomExtern } from '@/domain/externs/VirtualRoom'
import { parseVirtualMessage, SendType, type RoomMessage } from '@/domain/protocol/virtual'
import stringToHex from '@/utils/stringToHex'
import { VIRTUAL_ROOM_ID } from '@/constants/config'
import { sharedSiteInfo } from '@/utils/sharedSiteInfo'
import { isRelayUserId, relayUserId } from '../unified/channel'
import { UnifiedRoom } from '../unified/UnifiedRoom'
import Peer from './Peer'
import { RoomTransport } from './RoomTransport'

const roomId = stringToHex(VIRTUAL_ROOM_ID)
const transport = new RoomTransport(
  Peer.getInstance(),
  () => roomId,
  (value) => {
    const packet = parseVirtualMessage(value)
    return packet && !isRelayUserId(packet.userId) ? packet : null
  }
)
const unified = new UnifiedRoom<RoomMessage>(
  transport,
  () => roomId,
  ({ id, key, name, avatar, body }) => {
    const base = {
      id,
      peerId: key,
      userId: relayUserId(key),
      username: name,
      userAvatar: avatar ?? '',
      sendTime: Date.now()
    }
    const fromInfo = sharedSiteInfo()
    return body === undefined
      ? { ...base, type: SendType.SyncUser, joinTime: base.sendTime, fromInfo: { ...fromInfo, peerId: key } }
      : { ...base, type: SendType.GlobalText, body, atUsers: [], fromInfo }
  }
)

export const activateGlobalRelay = unified.setRelayRoom
export const getGlobalDiagnostics = unified.diagnostics

export const VirtualRoomImpl = VirtualRoomExtern.impl({
  peerId: transport.peerId,
  roomId,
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
})
