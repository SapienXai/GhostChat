import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { createStore, get, update } from 'idb-keyval'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { MAX_MESSAGE_LENGTH, validPublicKey } from '@/domain/decentralized/envelope'
import { PrivateSession, type Delivery, type Entry, type Mode } from '@/domain/decentralized/PrivateSession'
import { RELAYS, type RelayStatus, type RelayUrl } from '@/domain/decentralized/RelayTransport'
import type { RoomStatus } from '@/domain/impls/RoomTransport'

const identityStore = createStore('ghostchat-experimental-private', 'identity')
const inputStyle =
  'block w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-900'
const deliveryLabels: Record<Delivery, string> = {
  sending: 'Waiting for recipient',
  'relay-accepted': 'Accepted by relay · waiting for recipient',
  delivered: 'Delivered',
  unconfirmed: 'Delivery unconfirmed'
}

export default function PrivateNetwork() {
  const keyRef = useRef<Uint8Array | undefined>(undefined)
  const sessionRef = useRef<PrivateSession | undefined>(undefined)
  const lifetime = useRef<AbortController | undefined>(undefined)
  const [publicKey, setPublicKey] = useState('')
  const [peer, setPeer] = useState('')
  const [mode, setMode] = useState<Mode>('hybrid')
  const [selected, setSelected] = useState<RelayUrl[]>([...RELAYS])
  const [relayStates, setRelayStates] = useState<Partial<Record<RelayUrl, RelayStatus>>>({})
  const [rtc, setRtc] = useState<RoomStatus>()
  const [entries, setEntries] = useState<Entry[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => {
      controller.abort()
      sessionRef.current?.close()
      keyRef.current?.fill(0)
    }
  }, [])

  async function prepareIdentity() {
    const signal = lifetime.current?.signal
    if (!signal || busy) return
    setBusy(true)
    setError('')
    try {
      await update<Uint8Array>('private-key', (current) => current ?? generateSecretKey(), identityStore)
      const key = await get<Uint8Array>('private-key', identityStore)
      if (!key) throw new Error('Identity unavailable')
      if (!signal.aborted) {
        keyRef.current = key
        setPublicKey(getPublicKey(key))
      } else {
        key.fill(0)
      }
    } catch {
      if (!signal.aborted) setError('The browser could not open private identity storage.')
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  async function start() {
    const signal = lifetime.current?.signal
    if (!signal || busy || sessionRef.current) return
    const key = keyRef.current
    const recipient = peer.trim().toLowerCase()
    if (!key || !validPublicKey(recipient) || recipient === publicKey) {
      setError('Enter the other browser’s 64-character public key.')
      return
    }
    if (mode !== 'webrtc' && selected.length === 0) {
      setError('Choose at least one relay shared with the other browser.')
      return
    }
    setError('')
    setBusy(true)
    try {
      const session = await PrivateSession.start(key, recipient, mode, selected, signal, {
        onEntry: (entry) => setEntries((previous) => [...previous, entry].slice(-100)),
        onDelivery: (id, delivery, confirmedVia) =>
          setEntries((previous) =>
            previous.map((entry) => (entry.id === id ? { ...entry, delivery, confirmedVia } : entry))
          ),
        onRelay: (url, status) => setRelayStates((previous) => ({ ...previous, [url]: status })),
        onRtc: setRtc
      })
      if (signal.aborted) {
        session.close()
        return
      }
      sessionRef.current = session
      setConnected(true)
    } catch {
      if (!signal.aborted) setError('The private session could not start. Check the peer key.')
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  function stop() {
    sessionRef.current?.close()
    sessionRef.current = undefined
    setConnected(false)
    setRelayStates({})
    setEntries([])
    setDraft('')
    setRtc(undefined)
    setError('')
  }

  return (
    <div className="mt-3 space-y-3 text-sm">
      <p>Exchange public keys with a trusted peer. Keep this panel open on both devices during the test.</p>
      {mode !== 'webrtc' && (
        <p>
          Public relays see your IP address and recipient key and may retain encrypted traffic. Site and Global chats
          stay separate.
        </p>
      )}
      {error && (
        <p role="alert" className="text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}
      {!publicKey ? (
        <Button type="button" size="sm" disabled={busy} onClick={() => void prepareIdentity()}>
          Show my public key
        </Button>
      ) : (
        <>
          <label className="block">
            <span className="mb-1 block font-medium">Your public key</span>
            <input
              className={inputStyle}
              value={publicKey}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault()
              void start()
            }}
          >
            <fieldset className="space-y-3" disabled={connected || busy}>
              <label className="block">
                <span className="mb-1 block font-medium">Peer public key</span>
                <input
                  className={inputStyle}
                  value={peer}
                  maxLength={64}
                  required
                  spellCheck={false}
                  onChange={(event) => setPeer(event.target.value)}
                />
              </label>
              <label className="block">
                <span className="mb-1 block font-medium">Transport</span>
                <select className={inputStyle} value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
                  <option value="hybrid">WebRTC with Nostr fallback</option>
                  <option value="webrtc">WebRTC only</option>
                  <option value="nostr">Nostr only</option>
                </select>
              </label>
              {mode !== 'webrtc' && (
                <fieldset className="space-y-1">
                  <legend className="mb-1 font-medium">Public relays</legend>
                  {RELAYS.map((url) => (
                    <label key={url} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selected.includes(url)}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked ? [...selected, url] : selected.filter((relay) => relay !== url)
                          )
                        }
                      />
                      {new URL(url).hostname}
                    </label>
                  ))}
                </fieldset>
              )}
            </fieldset>
            {connected ? (
              <Button key="stop" type="button" size="sm" variant="outline" onClick={stop}>
                Stop private session
              </Button>
            ) : (
              <Button key="start" type="submit" size="sm" disabled={busy}>
                Start private session
              </Button>
            )}
          </form>
        </>
      )}
      {connected && (
        <>
          <ul aria-label="Transport status" className="space-y-1 text-xs" aria-live="polite">
            {rtc && <li>WebRTC · {rtc === 'peer-ready' ? 'channel ready' : rtc}</li>}
            {mode !== 'webrtc' &&
              selected.map((url) => (
                <li key={url}>
                  {new URL(url).hostname} · {relayStates[url] ?? 'connecting'}
                </li>
              ))}
          </ul>
          {entries.length > 0 && (
            <ol aria-label="Private messages" aria-live="polite" className="max-h-64 space-y-2 overflow-y-auto">
              {entries.map((entry) => (
                <li key={entry.id} className="rounded-lg bg-slate-100 px-3 py-2 dark:bg-slate-900">
                  <p className="whitespace-pre-wrap break-words">{entry.text}</p>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    {entry.receivedVia
                      ? 'Received via ' + entry.receivedVia
                      : entry.delivery && deliveryLabels[entry.delivery]}
                    {entry.confirmedVia && ' via ' + entry.confirmedVia}
                  </p>
                </li>
              ))}
            </ol>
          )}
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (sessionRef.current?.send(draft)) {
                setDraft('')
                setError('')
              } else {
                setError('Wait for pending messages to finish before sending again.')
              }
            }}
          >
            <label className="min-w-48 flex-1">
              <span className="mb-1 block font-medium">Private message</span>
              <input
                className={inputStyle}
                required
                maxLength={MAX_MESSAGE_LENGTH}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            <Button type="submit" size="sm" disabled={!draft.trim()}>
              Send private message
            </Button>
          </form>
        </>
      )}
    </div>
  )
}
