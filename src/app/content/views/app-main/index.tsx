import { type ReactNode, type FC, useEffect, useRef, type WheelEvent as ReactWheelEvent } from 'react'
import useResizable from '@/hooks/useResizable'
import { motion, AnimatePresence, useReducedMotion } from 'motion/react'
import AppStatusDomain from '@/domain/AppStatus'
import { useRemeshDomain, useRemeshQuery } from 'remesh-react'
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
  const { x, y } = useRemeshQuery(appStatusDomain.query.PositionQuery())

  const { width } = useWindowResize()

  const isOnRightSide = x >= width / 2 + 50

  const { size, setRef } = useResizable({
    initSize: Math.max(375, width / 6),
    maxSize: Math.max(Math.min(750, width / 3), 375),
    minSize: Math.max(375, width / 6),
    direction: isOnRightSide ? 'left' : 'right'
  })

  // Leave room above the 56px launcher so it cannot cover the composer.
  const launcherClearance = 60
  const panelTop = 32
  const reduceMotion = useReducedMotion()
  const panelWidth = Math.min(size, Math.max(0, width - 16))
  const anchorX = isOnRightSide
    ? Math.max(panelWidth + 8, Math.min(x, width - 8))
    : Math.max(8, Math.min(x, width - panelWidth - 8))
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
          initial={reduceMotion ? false : { opacity: 0, y: 6, x: isOnRightSide ? '-100%' : '0' }}
          animate={{ opacity: 1, y: 0, x: isOnRightSide ? '-100%' : '0' }}
          exit={{ opacity: 0, y: 10 }}
          transition={{ duration: reduceMotion ? 0 : 0.18, ease: 'easeOut' }}
          onWheelCapture={handleWheelCapture}
          style={{
            width: panelWidth,
            height: Math.max(0, Math.min(640, y - launcherClearance - panelTop)),
            left: anchorX,
            top: panelTop,
            bottom: `calc(100vh - ${y}px + ${launcherClearance}px)`
          }}
          className={cn(
            'fixed z-infinity mt-auto flex min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-300 bg-slate-50 font-sans text-slate-900 shadow-[0_18px_64px_-24px_rgba(15,23,42,0.55)] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100',
            className
          )}
        >
          {children}
          <div
            ref={setRef}
            className={cn(
              'absolute inset-y-3 z-infinity w-1 cursor-ew-resize rounded-xl bg-slate-300/65 opacity-0 shadow transition-opacity duration-200 ease-in hover:opacity-100 dark:bg-slate-600/85',
              isOnRightSide ? '-left-0.5' : '-right-0.5'
            )}
          ></div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

AppMain.displayName = 'AppMain'

export default AppMain
