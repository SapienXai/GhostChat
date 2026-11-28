import { useState } from 'react'
import { CircleCheckIcon, Clock3Icon } from 'lucide-react'
import type { Delivery } from '@/domain/impls/RoomTransport'
import type { Message } from '@/domain/MessageList'
import { MessageType } from '@/domain/protocol/messageType'

export const deliveryLabel: Record<Delivery, string> = {
  sending: 'Sending…',
  acknowledged: 'At least one peer accepted this message.',
  local: 'Local only',
  unconfirmed: 'Delivery unconfirmed'
}

export function MessageDelivery({ state }: { state: Delivery }) {
  if (state === 'acknowledged' || state === 'sending') {
    const Icon = state === 'acknowledged' ? CircleCheckIcon : Clock3Icon
    return (
      <span
        role="img"
        aria-label={deliveryLabel[state]}
        title={deliveryLabel[state]}
        data-delivery={state}
        className="mb-0.5 inline-flex shrink-0 self-end text-slate-500 dark:text-slate-300"
      >
        <Icon className="size-3.5" aria-hidden="true" />
      </span>
    )
  }

  return (
    <p
      data-delivery={state}
      className={
        state === 'unconfirmed'
          ? 'mt-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-200'
          : 'mt-0.5 text-[11px] text-slate-600 dark:text-slate-300'
      }
    >
      {deliveryLabel[state]}
    </p>
  )
}

function deliverySnapshot(messages: readonly Message[], userId?: string, previous?: ReadonlySet<string>) {
  const pending = new Set<string>()
  const changed: { id: string; state: Delivery }[] = []
  for (const message of messages) {
    if (message.type !== MessageType.Normal || message.userId !== userId || !message.delivery) continue
    if (message.delivery === 'sending') pending.add(message.id)
    else if (previous?.has(message.id)) changed.push({ id: message.id, state: message.delivery })
  }
  return { messages, userId, pending, changed }
}

export function DeliveryAnnouncements({ messages, userId }: { messages: readonly Message[]; userId?: string }) {
  const [snapshot, setSnapshot] = useState(() => deliverySnapshot(messages, userId))
  if (snapshot.messages !== messages || snapshot.userId !== userId) {
    const next = deliverySnapshot(messages, userId, snapshot.userId === userId ? snapshot.pending : undefined)
    setSnapshot({ ...next, changed: next.changed.length ? next.changed : snapshot.changed })
  }

  return (
    <div role="status" className="sr-only" data-ghostchat-delivery-announcements>
      {snapshot.changed.map(({ id, state }) => (
        <span key={id}>{deliveryLabel[state]} </span>
      ))}
    </div>
  )
}
