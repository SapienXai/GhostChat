import { type ReactNode, type FC, useEffect, useRef, useState, type WheelEvent as ReactWheelEvent } from 'react'
import {
  clampLauncher,
  clampPanelHeight,
  clampPanelWidth,
  LAUNCHER_SIZE,
  MIN_PANEL_HEIGHT
} from '@/utils/widgetGeometry'
import ResizeHandle from './resize-handle'
import { motion, AnimatePresence, useReducedMotion } from 'motion/react'
import AppStatusDomain from '@/domain/AppStatus'
import { useRemeshDomain, useRemeshQuery, useRemeshSend } from 'remesh-react'
import { cn } from '@/utils'
import useWindowResize from '@/hooks/useWindowResize'

export interface AppMainProps {
  children?: ReactNode
  className?: string
}

const canScrollVertically = (element: HTMLElement, deltaY: number) => {
  const style = window.getComputedStyle(element)
  const overflowY = style.overflowY === 'visible' ? style.overflow : style.overflowY
  const isScrollable =
    (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
    element.scrollHeight > element.clientHeight
  if (!isScrollable) return false
  if (deltaY < 0) {
    return element.scrollTop > 0
  }
  if (deltaY > 0) {
    return element.scrollTop + element.clientHeight < element.scrollHeight
  }
  return false
}

const isScrollableContainer = (element: HTMLElement) => {
  const style = window.getComputedStyle(element)
  const overflowY = style.overflowY === 'visible' ? style.overflow : style.overflowY
  return (
    (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
    element.scrollHeight > element.clientHeight
  )
}

const normalizeWheelDelta = (event: WheelEvent) => {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    return { deltaX: event.deltaX * 16, deltaY: event.deltaY * 16 }
  }
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return { deltaX: event.deltaX * window.innerWidth, deltaY: event.deltaY * window.innerHeight }
  }
  return { deltaX: event.deltaX, deltaY: event.deltaY }
}

const AppMain: FC<AppMainProps> = ({ children, className }) => {
  const appStatusDomain = useRemeshDomain(AppStatusDomain())
  const appOpenStatus = useRemeshQuery(appStatusDomain.query.OpenQuery())
  const send = useRemeshSend()
  const position = useRemeshQuery(appStatusDomain.query.PositionQuery())
  const storedWidth = useRemeshQuery(appStatusDomain.query.PanelWidthQuery())
  const storedHeight = useRemeshQuery(appStatusDomain.query.PanelHeightQuery())
  const { width, height } = useWindowResize()
  const { x, y } = clampLauncher(position.x, position.y, width, height)
  const [previewWidth, setPreviewWidth] = useState<number>()
  const [previewHeight, setPreviewHeight] = useState<number>()
  const right = x >= width / 2
  const panelWidth = clampPanelWidth(previewWidth ?? storedWidth, width)
  const reduceMotion = useReducedMotion()
  const above = y - LAUNCHER_SIZE - 10
  const below = height - y - 18
  const aboveLauncher = above >= below
  const availableHeight = Math.max(0, Math.max(above, below) - 8)
  const panelHeight = clampPanelHeight(previewHeight ?? storedHeight, availableHeight)
  const panelTop = aboveLauncher ? above - panelHeight : y + 10
  const panelLeft = Math.max(
    8,
    Math.min(right ? x + LAUNCHER_SIZE / 2 - panelWidth : x - LAUNCHER_SIZE / 2, width - panelWidth - 8)
  )
  const containerRef = useRef<HTMLDivElement | null>(null)
  const handleWheelCapture = (event: ReactWheelEvent<HTMLDivElement>) => {
    const container = event.currentTarget
    let current = event.target as HTMLElement | null

    while (current && current !== container) {
      if (canScrollVertically(current, event.deltaY)) {
        return
      }
      current = current.parentElement
    }

    event.preventDefault()
    event.stopPropagation()
  }

  useEffect(() => {
    if (!appOpenStatus) return
    const captureOptions: AddEventListenerOptions = { capture: true, passive: false }
    const removeOptions: EventListenerOptions = { capture: true }

    const handleWindowWheel = (event: WheelEvent) => {
      const container = containerRef.current
      if (!container) return

      const path = event.composedPath()
      const isInside = path.includes(container)
      if (!isInside) return
      if (event.ctrlKey || event.metaKey) return

      const { deltaX, deltaY } = normalizeWheelDelta(event)
      event.preventDefault()
      event.stopPropagation()

      let fallbackScrollable: HTMLElement | null = null
      for (const item of path) {
        if (!(item instanceof HTMLElement)) continue
        if (item === container) break
        if (!isScrollableContainer(item)) continue
        if (!fallbackScrollable) {
          fallbackScrollable = item
        }
        if (canScrollVertically(item, deltaY)) {
          item.scrollTop += deltaY
          if (deltaX !== 0) {
            item.scrollLeft += deltaX
          }
          return
        }
      }

      if (fallbackScrollable) {
        fallbackScrollable.scrollTop += deltaY
        if (deltaX !== 0) {
          fallbackScrollable.scrollLeft += deltaX
        }
      }
    }

    window.addEventListener('wheel', handleWindowWheel, captureOptions)
    return () => {
      window.removeEventListener('wheel', handleWindowWheel, removeOptions)
    }
  }, [appOpenStatus])

  return (
    <AnimatePresence>
      {appOpenStatus && (
        <motion.div
          ref={containerRef}
          aria-label="GhostChat panel"
          role="region"
          data-ghostchat-panel="true"
          initial={reduceMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 10 }}
          transition={{ duration: reduceMotion ? 0 : 0.18, ease: 'easeOut' }}
          onWheelCapture={handleWheelCapture}
          style={{
            width: panelWidth,
            height: panelHeight,
            left: panelLeft,
            top: panelTop
          }}
          className={cn('gc-widget fixed z-infinity min-w-0 font-sans', className)}
        >
          <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-[inherit]">{children}</div>
          {width >= 520 && (
            <ResizeHandle
              edge={right ? 'left' : 'right'}
              size={panelWidth}
              clamp={(value) => clampPanelWidth(value, width)}
              onPreview={setPreviewWidth}
              onSave={(value) => send(appStatusDomain.command.UpdatePanelWidthCommand(value))}
            />
          )}
          {availableHeight > MIN_PANEL_HEIGHT && (
            <ResizeHandle
              edge={aboveLauncher ? 'top' : 'bottom'}
              size={panelHeight}
              clamp={(value) => clampPanelHeight(value, availableHeight)}
              onPreview={setPreviewHeight}
              onSave={(value) => send(appStatusDomain.command.UpdatePanelHeightCommand(value))}
            />
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

AppMain.displayName = 'AppMain'

export default AppMain
