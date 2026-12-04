import assert from 'node:assert/strict'
import test from 'node:test'
import type { Browser } from 'wxt/browser'
import type { DeliveryUpdate, RoomTransport } from '../src/domain/impls/RoomTransport'
import type { RelayInput, RelayOutput } from '../src/domain/unified/channel'
import { createDomainRoomId } from '../src/utils/roomRouting'

test('reports a direct ACK immediately while relay delivery remains active', async (context) => {
  const roomId = createDomainRoomId('example.com')
  const consentKey = 'ghostchat.relay-consent.v1:' + roomId
  const inputs: RelayInput[] = []
  let receive: ((message: RelayOutput) => void) | undefined
  let directReceipt: Parameters<RoomTransport<Packet>['onDirectReceipt']>[0] | undefined
  let revoke: ((changes: Record<string, { newValue: unknown }>, area: string) => void) | undefined
  const port = {
    onMessage: {
      addListener(listener: typeof receive) {
        receive = listener
      }
    },
    onDisconnect: { addListener() {} },
    postMessage(message: RelayInput) {
      inputs.push(message)
    },
    disconnect() {}
  }
  const api = {
    runtime: { id: 'ghostchat-test', connect: () => port },
    storage: {
      local: { get: async () => ({ [consentKey]: true }) },
      onChanged: {
        addListener(listener: typeof revoke) {
          revoke = listener
        },
        removeListener() {}
      }
    }
  }
  const global = globalThis as typeof globalThis & { chrome: typeof Browser }
  const original = Object.getOwnPropertyDescriptor(global, 'chrome')
  Object.defineProperty(global, 'chrome', { configurable: true, value: api })
  context.after(() => {
    if (original) Object.defineProperty(global, 'chrome', original)
    else Reflect.deleteProperty(global, 'chrome')
  })

  type Packet = {
    type: 'Text'
    id: string
    body: string
    userId: string
    username: string
    userAvatar: string
    sendTime: number
  }
  const { UnifiedRoom } = await import('../src/domain/unified/UnifiedRoom')
  const sends: (boolean | undefined)[] = []
  const direct = {
    peerId: 'local',
    confirmedPeers: ['remote'],
    discoveredPeers: ['remote'],
    sendMessage(_packet: Packet, _target?: string[], _confirm?: boolean, perPeer?: boolean) {
      sends.push(perPeer)
      return 'sending'
    },
    onStatus() {},
    onReady() {},
    onLeaveRoom() {},
    onMessage() {},
    onDelivery() {},
    onDirectReceipt(listener: typeof directReceipt) {
      directReceipt = listener
    },
    onControl() {}
  }
  const room = new UnifiedRoom(
    direct as unknown as RoomTransport<Packet>,
    () => roomId,
    () => {
      throw new Error('Unexpected relay text')
    }
  )
  context.after(() => room.reset())
  const packet: Packet = {
    type: 'Text',
    id: 'message-1',
    body: 'hello',
    userId: 'local',
    username: 'Local',
    userAvatar: '',
    sendTime: Date.now()
  }
  const receipts: DeliveryUpdate[] = []
  room.onDelivery((update) => receipts.push(update))
  room.setRelayRoom(roomId)
  await Promise.resolve()
  receive!({ type: 'peers', keys: [] })
  assert.equal(room.sendMessage(packet, undefined, true), 'sending')
  assert.equal(inputs.at(-1)?.type, 'send')
  directReceipt!(packet.id, 'remote')
  assert.deepEqual(receipts, [{ id: packet.id, state: 'acknowledged' }])
  assert.deepEqual(inputs.at(-1), { type: 'receipt', id: packet.id, peer: 'remote' })
  for (let index = 2; index <= 8; index++)
    assert.equal(room.sendMessage({ ...packet, id: 'message-' + index }, undefined, true), 'sending')
  assert.equal(room.sendMessage({ ...packet, id: 'message-9' }, undefined, true), 'sending')
  assert.equal(sends.at(-1), undefined)
  receive!({ type: 'delivery', id: packet.id, delivered: false })
  revoke!({ [consentKey]: { newValue: false } }, 'local')
  await Promise.resolve()
  assert.deepEqual(receipts, [{ id: packet.id, state: 'acknowledged' }])
})
