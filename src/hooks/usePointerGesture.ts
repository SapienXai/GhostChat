import { useEffect, useRef, type PointerEvent } from 'react'

export function usePointerGesture<T extends HTMLElement>(
  onMove: (dx: number, dy: number) => void,
  onEnd: (cancelled: boolean) => void,
  threshold = 0
) {
  const gesture = useRef<{ id: number; x: number; y: number; dx: number; dy: number; moved: boolean }>(undefined)
  const frame = useRef(0)
  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  const finish = (event: PointerEvent<T>, cancelled: boolean) => {
    const active = gesture.current
    if (!active || active.id !== event.pointerId) return
    gesture.current = undefined
    cancelAnimationFrame(frame.current)
    frame.current = 0
    if (active.moved) {
      if (!cancelled) onMove(active.dx, active.dy)
      onEnd(cancelled)
    }
  }
  return {
    onPointerDown(event: PointerEvent<T>) {
      if (!event.isPrimary || event.button !== 0) return
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0, moved: false }
      event.currentTarget.setPointerCapture?.(event.pointerId)
    },
    onPointerMove(event: PointerEvent<T>) {
      const active = gesture.current
      if (!active || active.id !== event.pointerId) return
      active.dx = event.clientX - active.x
      active.dy = event.clientY - active.y
      if (!active.moved && Math.hypot(active.dx, active.dy) < threshold) return
      active.moved = true
      if (!frame.current) {
        frame.current = requestAnimationFrame(() => {
          frame.current = 0
          onMove(active.dx, active.dy)
        })
      }
    },
    onPointerUp(event: PointerEvent<T>) {
      finish(event, false)
    },
    onPointerCancel(event: PointerEvent<T>) {
      finish(event, true)
    },
    onLostPointerCapture(event: PointerEvent<T>) {
      finish(event, true)
    }
  }
}
