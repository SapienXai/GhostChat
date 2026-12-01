import { Remesh } from 'remesh'
import type { Delivery, DeliveryUpdate, RoomStatus, Unsubscribe } from '../impls/RoomTransport'
import type { RoomMessage } from '../ChatRoom'

export type RoomScope = 'local' | 'global'

export interface ChatRoom {
  readonly peerId: string
  readonly roomId: string
  readonly scope: RoomScope
  joinRoom: () => void
  setLocalRoomId: (roomId: string) => void
  setScope: (scope: RoomScope) => void
  onStatus: (callback: (status: RoomStatus) => void) => Unsubscribe
  onReady: (callback: (roomId: string) => void) => Unsubscribe
  sendMessage: (message: RoomMessage, id?: string | string[], confirm?: boolean, allowRelay?: boolean) => Delivery
  onDelivery: (callback: (update: DeliveryUpdate) => void) => Unsubscribe
  onMessage: (callback: (message: RoomMessage) => void) => Unsubscribe
  leaveRoom: () => void
  onJoinRoom: (callback: (id: string) => void) => Unsubscribe
  onLeaveRoom: (callback: (id: string) => void) => Unsubscribe
  onError: (callback: (error: Error) => void) => Unsubscribe
}

export const ChatRoomExtern = Remesh.extern<ChatRoom>({
  default: {
    peerId: '',
    roomId: '',
    scope: 'local',
    joinRoom: () => {
      throw new Error('"joinRoom" not implemented.')
    },
    setLocalRoomId: () => {
      throw new Error('"setLocalRoomId" not implemented.')
    },
    setScope: () => {
      throw new Error('"setScope" not implemented.')
    },
    onStatus: () => () => {},
    onReady: () => {
      throw new Error('"onReady" not implemented.')
    },
    sendMessage: () => {
      throw new Error('"sendMessage" not implemented.')
    },
    onDelivery: () => {
      throw new Error('onDelivery not implemented.')
    },
    onMessage: () => {
      throw new Error('"onMessage" not implemented.')
    },
    leaveRoom: () => {
      throw new Error('"leaveRoom" not implemented.')
    },
    onJoinRoom: () => {
      throw new Error('"onJoinRoom" not implemented.')
    },
    onLeaveRoom: () => {
      throw new Error('"onLeaveRoom" not implemented.')
    },
    onError: () => {
      throw new Error('"onError" not implemented.')
    }
  }
})
