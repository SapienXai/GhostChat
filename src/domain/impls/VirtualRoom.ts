import { VirtualRoomExtern } from '@/domain/externs/VirtualRoom'
import { parseVirtualMessage } from '@/domain/protocol/virtual'
import stringToHex from '@/utils/stringToHex'
import { VIRTUAL_ROOM_ID } from '@/constants/config'
import Peer from './Peer'
import { RoomTransport } from './RoomTransport'

const roomId = stringToHex(VIRTUAL_ROOM_ID)
const transport = new RoomTransport(Peer.getInstance(), () => roomId, parseVirtualMessage)

export const VirtualRoomImpl = VirtualRoomExtern.impl({
  peerId: transport.peerId,
  roomId,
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
})
