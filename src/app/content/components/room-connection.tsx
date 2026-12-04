import { useEffect, useState } from 'react'
import { browser } from 'wxt/browser'
import { Button } from '@/components/ui/button'
import { EVENT } from '@/constants/event'
import { messenger } from '@/messenger'
import { activateWebsiteRelay, getWebsiteDiagnostics } from '@/domain/impls/ChatRoom'
import { activateGlobalRelay, getGlobalDiagnostics } from '@/domain/impls/VirtualRoom'
import { getCurrentDomainRoomId, GLOBAL_LOBBY_ROOM_ID, type RoomId } from '@/utils/roomRouting'

type Snapshot = Awaited<ReturnType<typeof getWebsiteDiagnostics>>

export default function RoomConnection({ room, active, show }: { room: RoomId; active: boolean; show: boolean }) {
  const isGlobal = room === GLOBAL_LOBBY_ROOM_ID
  const canUseRelay = isGlobal || room === getCurrentDomainRoomId()
  const useRelay = isGlobal ? activateGlobalRelay : activateWebsiteRelay
  const getDiagnostics = isGlobal ? getGlobalDiagnostics : getWebsiteDiagnostics
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [suggest, setSuggest] = useState(false)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [manualCopy, setManualCopy] = useState('')

  useEffect(() => {
    if (!active || !canUseRelay) return
    const stop = () => useRelay()
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) useRelay(room)
    }
    useRelay(room)
    window.addEventListener('pagehide', stop)
    window.addEventListener('pageshow', restore)
    return () => {
      stop()
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('pageshow', restore)
    }
  }, [active, canUseRelay, room, useRelay])

  useEffect(() => {
    if (!active || !canUseRelay) return
    const timeout = window.setTimeout(() => setSuggest(true), 7_000)
    return () => {
      window.clearTimeout(timeout)
      setSuggest(false)
    }
  }, [active, canUseRelay])

  useEffect(() => {
    if (!show && (!active || !suggest)) return
    let mounted = true
    let updating = false
    const update = async () => {
      if (updating) return
      updating = true
      try {
        const next = await getDiagnostics(diagnosticsOpen && show)
        if (mounted) setSnapshot(next)
      } finally {
        updating = false
      }
    }
    void update()
    const timer = window.setInterval(update, diagnosticsOpen && show ? 1_000 : 2_500)
    return () => {
      mounted = false
      window.clearInterval(timer)
    }
  }, [active, diagnosticsOpen, getDiagnostics, show, suggest])

  const enabled = snapshot?.relayAuthorization === 'allowed'
  const offered = active && suggest && snapshot?.relayAuthorization === 'off' && !snapshot.profileReady
  if (!show && !offered) return null

  const { version, manifest_version: manifestVersion } = browser.runtime.getManifest()
  const protocol = 'WebRTC v2 / Nostr Unified v1'
  const report = snapshot && {
    version,
    manifestVersion,
    buildCommit: __BUILD_COMMIT__,
    protocol,
    scope: isGlobal ? 'Global' : 'Website',
    room: '[redacted]',
    ...snapshot
  }

  return (
    <section
      aria-label="Connection privacy"
      className="max-h-56 space-y-2 overflow-y-auto border-b border-slate-200 px-4 py-2 text-sm dark:border-slate-700"
    >
      <p className="text-xs text-slate-600 dark:text-slate-300">
        {offered && !show
          ? 'Waiting for a direct peer. Both people can allow fallback to connect through public relays.'
          : enabled
            ? 'Connection fallback is allowed in this room.'
            : 'This room uses direct connections.'}
      </p>
      {canUseRelay && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={async (event) => {
            if (!event.nativeEvent.isTrusted) return
            setFeedback('')
            try {
              await messenger.sendMessage(EVENT.ROOM_FALLBACK_OPTIONS, room)
            } catch {
              setFeedback('Could not open connection settings.')
            }
          }}
        >
          {show ? 'Manage connection fallback' : 'Review fallback'}
        </Button>
      )}
      {show && (
        <details onToggle={(event) => setDiagnosticsOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer text-xs font-medium">Connection diagnostics</summary>
          {diagnosticsOpen && snapshot && report && (
            <div className="mt-2 space-y-2">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt>Version and build</dt>
                <dd className="break-all">
                  {version} (MV{manifestVersion}) · {__BUILD_COMMIT__}
                </dd>
                <dt>Protocol</dt>
                <dd>{protocol}</dd>
                <dt>Canonical room</dt>
                <dd className="break-all">{room}</dd>
                <dt>Signaling</dt>
                <dd className="break-all">
                  {snapshot.endpoint} · {snapshot.signaling}
                </dd>
                <dt>Direct discovery</dt>
                <dd>
                  {snapshot.discovered} peers · {snapshot.roomStatus}
                </dd>
                <dt>ICE and channel</dt>
                <dd>
                  {snapshot.connections
                    .map(({ ice, candidate, channel }) => `${ice} / ${candidate} / ${channel}`)
                    .join(', ') || 'No active connection'}
                </dd>
                <dt>Profiles</dt>
                <dd>
                  {snapshot.profileReady} ready · {snapshot.profilePending} verifying
                </dd>
                <dt>Relays</dt>
                <dd>
                  {snapshot.relayAuthorization} · {snapshot.connectedRelays} subscribed · {snapshot.relayPeers} relay
                  peers
                </dd>
                <dt>Active transport</dt>
                <dd>{snapshot.activeTransport}</dd>
                <dt>Delivery</dt>
                <dd>
                  {snapshot.delivery.queued} queued · {snapshot.delivery.pending} pending ·{' '}
                  {snapshot.delivery.acknowledged} acknowledged · {snapshot.delivery.unconfirmed} unconfirmed
                </dd>
                <dt>ACKs</dt>
                <dd>
                  {snapshot.delivery.directReceipts} direct · {snapshot.delivery.relayConfirmed} relay
                </dd>
                <dt>Last failure</dt>
                <dd>{snapshot.lastFailure ?? 'None recorded'}</dd>
              </dl>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={async (event) => {
                  if (!event.nativeEvent.isTrusted) return
                  const text = JSON.stringify(report, null, 2)
                  try {
                    await navigator.clipboard.writeText(text)
                    setManualCopy('')
                    setFeedback('Copied redacted diagnostics.')
                  } catch {
                    setManualCopy(text)
                    setFeedback('Clipboard unavailable. Select the redacted report to copy it.')
                  }
                }}
              >
                Copy diagnostics
              </Button>
              {manualCopy && (
                <textarea aria-label="Redacted diagnostics" className="w-full text-xs" readOnly value={manualCopy} />
              )}
            </div>
          )}
        </details>
      )}
      <p role="status" className="text-xs">
        {feedback}
      </p>
    </section>
  )
}
