import { useEffect, useRef } from 'react'
import { usePointerGesture } from '@/hooks/usePointerGesture'

interface ResizeHandleProps {
  edge: 'left' | 'right' | 'top' | 'bottom'
  size: number
  clamp: (value: number) => number
  onPreview: (value: number | undefined) => void
  onSave: (value: number) => void
}

export default function ResizeHandle({ edge, size, clamp, onPreview, onSave }: ResizeHandleProps) {
  const horizontal = edge === 'left' || edge === 'right'
  const direction = edge === 'left' || edge === 'top' ? -1 : 1
  const dimension = horizontal ? 'width' : 'height'
  const negativeKey = horizontal ? 'ArrowLeft' : 'ArrowUp'
  const positiveKey = horizontal ? 'ArrowRight' : 'ArrowDown'
  const from = useRef(0)
  const target = useRef(0)
  const resize = usePointerGesture<HTMLButtonElement>(
    (dx, dy) => {
      target.current = clamp(from.current + (horizontal ? dx : dy) * direction)
      onPreview(target.current)
    },
    (cancelled) => {
      if (!cancelled && target.current !== from.current) onSave(target.current)
      onPreview(undefined)
    }
  )
  useEffect(() => () => onPreview(undefined), [onPreview])

  return (
    <button
      type="button"
      aria-label={`Resize GhostChat ${dimension}`}
      aria-keyshortcuts={`${negativeKey} ${positiveKey}`}
      title={`Resize GhostChat ${dimension} · use arrow keys`}
      {...resize}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        from.current = size
        resize.onPointerDown(event)
      }}
      onKeyDown={(event) => {
        if (event.key !== negativeKey && event.key !== positiveKey) return
        event.preventDefault()
        const delta = event.key === positiveKey ? 16 : -16
        const next = clamp(size + delta * direction)
        if (next !== size) onSave(next)
      }}
      data-edge={edge}
      className="gc-resize absolute z-10 select-none rounded-sm p-0"
    />
  )
}
