import { type FC, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { MonitorIcon, MoonIcon, PauseIcon, PlayIcon, SettingsIcon, SunIcon } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { browser } from '#imports'
import { useRemeshDomain, useRemeshQuery, useRemeshSend } from 'remesh-react'
import { Button } from '@/components/ui/button'
import AppStatusDomain from '@/domain/AppStatus'
import UserInfoDomain from '@/domain/UserInfo'
import { EVENT } from '@/constants/event'
import { messenger } from '@/messenger'
import { usePointerGesture } from '@/hooks/usePointerGesture'
import useWindowResize from '@/hooks/useWindowResize'
import useTriggerAway from '@/hooks/useTriggerAway'
import { cn } from '@/utils'
import { clampLauncher, LAUNCHER_SIZE } from '@/utils/widgetGeometry'

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
const subscribeToMotion = (update: () => void) => {
  reducedMotion.addEventListener('change', update)
  document.addEventListener('visibilitychange', update)
  return () => {
    reducedMotion.removeEventListener('change', update)
    document.removeEventListener('visibilitychange', update)
  }
}
const automaticMotion = () => !reducedMotion.matches && document.visibilityState === 'visible'

const AppButton: FC = () => {
  const send = useRemeshSend()
  const status = useRemeshDomain(AppStatusDomain())
  const userDomain = useRemeshDomain(UserInfoDomain())
  const user = useRemeshQuery(userDomain.query.UserInfoQuery())
  const open = useRemeshQuery(status.query.OpenQuery())
  const hasUnreadQuery = useRemeshQuery(status.query.HasUnreadQuery())
  const saved = useRemeshQuery(status.query.PositionQuery())
  const { width, height } = useWindowResize()
  const position = clampLauncher(saved.x, saved.y, width, height)
  const [menuOpen, setMenuOpen] = useState(false)
  const [animationPaused, setAnimationPaused] = useState(false)
  const motionAllowed = useSyncExternalStore(subscribeToMotion, automaticMotion)
  const animating = motionAllowed && !animationPaused
  const video = useRef<HTMLVideoElement>(null)
  const [videoUrl] = useState(() => browser.runtime.getURL('/ghostchat_transparent.webm'))
  useEffect(() => {
    const element = video.current
    if (!element) return
    if (animating) void element.play().catch(() => {})
    else element.pause()
  }, [animating])
  const { setRef: appMenuRef } = useTriggerAway(['click'], () => setMenuOpen(false))
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (menuOpen) menu.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [menuOpen])
  const origin = useRef(position)
  const destination = useRef(position)
  const dragged = useRef(false)
  const audioContextRef = useRef<AudioContext | null>(null)
  const canPlaySoundRef = useRef(false)
  const prevHasUnreadRef = useRef(hasUnreadQuery)
  const lastPingAtRef = useRef(0)
  const drag = usePointerGesture<HTMLButtonElement>(
    (dx, dy) => {
      dragged.current = true
      destination.current = clampLauncher(origin.current.x + dx, origin.current.y + dy, width, height)
      send(status.command.PreviewPositionCommand(destination.current))
    },
    (cancelled) =>
      send(
        cancelled
          ? status.command.PreviewPositionCommand(origin.current)
          : status.command.UpdatePositionCommand(destination.current)
      ),
    5
  )

  useEffect(
    () => () => {
      if (audioContextRef.current) void audioContextRef.current.close()
    },
    []
  )

  const playMessagePing = () => {
    const now = Date.now()
    if (now - lastPingAtRef.current < 350) return
    lastPingAtRef.current = now

    const AudioContextCtor = globalThis.AudioContext || (globalThis as any).webkitAudioContext
    if (!AudioContextCtor) return

    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContextCtor()
    }

    const ctx = audioContextRef.current
    if (!ctx) return
    if (ctx.state === 'suspended' && !canPlaySoundRef.current) return

    const start = ctx.currentTime + 0.01
    const gain = ctx.createGain()
    const osc = ctx.createOscillator()

    osc.type = 'sine'
    osc.frequency.setValueAtTime(820, start)
    osc.frequency.exponentialRampToValueAtTime(1240, start + 0.08)

    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(0.08, start + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.14)

    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(start)
    osc.stop(start + 0.16)
  }

  useEffect(() => {
    const hadUnread = prevHasUnreadRef.current
    const hasNewUnread = !hadUnread && hasUnreadQuery
    prevHasUnreadRef.current = hasUnreadQuery
    if (!hasNewUnread) return
    playMessagePing()
  }, [hasUnreadQuery])

  const openOptions = () => void messenger.sendMessage(EVENT.OPTIONS_PAGE_OPEN, undefined).catch(() => {})
  const move = (dx: number, dy: number) => {
    send(status.command.UpdatePositionCommand(clampLauncher(position.x + dx, position.y + dy, width, height)))
  }

  return (
    <div
      ref={appMenuRef}
      className="fixed z-infinity -translate-x-1/2"
      style={{ left: position.x, bottom: height - position.y }}
    >
      {menuOpen && (
        <div
          ref={menu}
          className={cn(
            'gc-menu absolute grid min-w-36 gap-0.5 p-1',
            position.y > 225 ? 'bottom-full mb-2' : 'top-full mt-2',
            position.x >= width / 2 ? 'right-0' : 'left-0'
          )}
          role="group"
          aria-label="GhostChat launcher options"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setMenuOpen(false)
              button.current?.focus()
            }
          }}
        >
          {(
            [
              { value: 'system', label: 'Use system theme', Icon: MonitorIcon },
              { value: 'light', label: 'Use light theme', Icon: SunIcon },
              { value: 'dark', label: 'Use dark theme', Icon: MoonIcon }
            ] as const
          ).map(({ value, label, Icon }) => (
            <Button
              key={value}
              type="button"
              variant="ghost"
              size="sm"
              className="justify-start px-2 text-xs"
              aria-pressed={user ? user.themeMode === value : undefined}
              onClick={() => {
                if (user) send(userDomain.command.UpdateUserInfoCommand({ ...user, themeMode: value }))
                else openOptions()
                setMenuOpen(false)
                button.current?.focus()
              }}
            >
              <Icon aria-hidden="true" />
              {label}
            </Button>
          ))}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="justify-start px-2 text-xs"
            onClick={() => {
              setAnimationPaused((previous) => !previous)
              setMenuOpen(false)
              button.current?.focus()
            }}
          >
            {animationPaused ? <PlayIcon aria-hidden="true" /> : <PauseIcon aria-hidden="true" />}
            {animationPaused ? 'Resume animation' : 'Pause animation'}
          </Button>
          <Button variant="ghost" size="sm" className="justify-start px-2 text-xs" onClick={openOptions}>
            <SettingsIcon aria-hidden="true" /> Open settings
          </Button>
        </div>
      )}
      <Button
        ref={button}
        data-ghostchat-launcher
        data-animated={animating}
        style={{ width: LAUNCHER_SIZE, height: LAUNCHER_SIZE }}
        aria-label={open ? 'Close GhostChat' : 'Open GhostChat'}
        aria-expanded={open}
        title={hasUnreadQuery ? 'GhostChat · unread messages' : 'GhostChat'}
        {...drag}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          dragged.current = false
          origin.current = position
          canPlaySoundRef.current = true
          if (audioContextRef.current?.state === 'suspended') void audioContextRef.current.resume()
          drag.onPointerDown(event)
        }}
        onClick={(event) => {
          if (dragged.current && event.detail !== 0) {
            dragged.current = false
            return
          }
          setMenuOpen(false)
          send(status.command.UpdateOpenCommand(!open))
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenuOpen((previous) => !previous)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault()
            setMenuOpen((previous) => !previous)
          }
          const steps: Record<string, [number, number]> = {
            ArrowLeft: [-20, 0],
            ArrowRight: [20, 0],
            ArrowUp: [0, -20],
            ArrowDown: [0, 20]
          }
          const step = steps[event.key]
          if (event.altKey && step) {
            event.preventDefault()
            move(...step)
          }
        }}
        className="gc-launcher relative z-20 touch-none overflow-visible rounded-full p-0 text-xs shadow-lg shadow-slate-500/50 active:cursor-grabbing"
      >
        <AnimatePresence>
          {hasUnreadQuery && (
            <motion.div
              aria-hidden="true"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: animating ? 0.1 : 0 }}
              className="absolute -right-2 -top-2 z-30 flex size-7 items-center justify-center"
            >
              <span className="gc-launcher-ping absolute inline-flex size-full rounded-full bg-lime-300 opacity-80" />
              <motion.span
                animate={{ scale: animating ? [1, 1.18, 1] : 1 }}
                transition={animating ? { duration: 1.05, repeat: Infinity, ease: 'easeInOut' } : { duration: 0 }}
                className="relative inline-flex size-4 rounded-full bg-lime-400 shadow-[0_0_12px_rgba(132,204,22,0.95)]"
              />
            </motion.div>
          )}
        </AnimatePresence>
        <div className="relative z-15 h-full w-full rounded-full p-0.5">
          <video
            ref={video}
            src={videoUrl}
            autoPlay={animating}
            loop
            muted
            playsInline
            preload="auto"
            draggable={false}
            aria-hidden="true"
            className="pointer-events-none h-full w-full select-none rounded-full object-cover"
          />
        </div>
      </Button>
    </div>
  )
}

export default AppButton
