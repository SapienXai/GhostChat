import { Remesh } from 'remesh'
import type { Delivery, DeliveryUpdate, RoomStatus, Unsubscribe } from '../impls/RoomTransport'
import type { RoomMessage } from '@/domain/VirtualRoom'

export interface VirtualRoom {
  readonly peerId: string
  readonly roomId: string
  joinRoom: () => void
  sendMessage: (message: RoomMessage, id?: string | string[], confirm?: boolean, allowRelay?: boolean) => Delivery
  onStatus: (callback: (status: RoomStatus) => void) => Unsubscribe
  onReady: (callback: (roomId: string) => void) => Unsubscribe
  onDelivery: (callback: (update: DeliveryUpdate) => void) => Unsubscribe
  onMessage: (callback: (message: RoomMessage) => void) => Unsubscribe
  leaveRoom: () => void
  onJoinRoom: (callback: (id: string) => void) => Unsubscribe
  onLeaveRoom: (callback: (id: string) => void) => Unsubscribe
  onError: (callback: (error: Error) => void) => Unsubscribe
}

export const VirtualRoomExtern = Remesh.extern<VirtualRoom>({
  default: {
    peerId: '',
    roomId: '',
    joinRoom: () => {
      throw new Error('"joinRoom" not implemented.')
    },
    sendMessage: () => {
      throw new Error('"sendMessage" not implemented.')
    },
    onStatus: () => () => {},
    onReady: () => {
      throw new Error('onReady not implemented.')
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
