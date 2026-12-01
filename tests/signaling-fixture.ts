import { createServer } from 'node:http'
import { Server } from 'socket.io'
import { createServer as createSecureServer } from 'node:https'
import { readFile } from 'node:fs/promises'

export function fixtureUsesPackagedSignaling() {
  return process.env.GHOSTCHAT_FIXTURE_EXACT === '1'
}

async function fixtureServer() {
  if (!fixtureUsesPackagedSignaling()) return createServer()
  const key = process.env.GHOSTCHAT_FIXTURE_TLS_KEY
  const cert = process.env.GHOSTCHAT_FIXTURE_TLS_CERT
  if (!key || !cert) throw new Error('Packaged signaling fixture requires a local TLS key and certificate')
  return createSecureServer({ key: await readFile(key), cert: await readFile(cert) })
}

export async function startSignaling(port: number) {
  const http = await fixtureServer()
  const io = new Server(http, { transports: ['websocket'], allowEIO3: false })
  const joined: string[] = []
  const candidateTypes = new Set<string>()
  const relayCandidatesOnly = process.env.GHOSTCHAT_TURN_FALLBACK_TEST === '1'
  let directCandidatesDropped = 0
  const peers = new Map<string, { joins: number; offers: number; answers: number; candidates: number }>()
  io.on('connection', (socket) => {
    const id = String(socket.handshake.query.id)
    const counts = peers.get(id) ?? { joins: 0, offers: 0, answers: 0, candidates: 0 }
    peers.set(id, counts)
    void socket.join(`peer:${id}`)
    socket.emit('open', id)
    socket.on('join', async (roomId: string, metadata?: string) => {
      await socket.join(roomId)
      counts.joins += 1
      joined.push(roomId)
      socket.to(roomId).emit('join', roomId, id, metadata)
    })
    socket.on('signal', (message) => {
      if (message.signal?.type === 'candidate') {
        counts.candidates += 1
        const kind = /\styp\s+(\w+)/.exec(message.signal.data.candidate)?.[1]
        if (relayCandidatesOnly && kind !== 'relay') {
          directCandidatesDropped++
          return
        }
        if (kind) candidateTypes.add(kind)
      }
      if (message.signal?.type === 'sdp') {
        if (message.signal.data.type === 'offer') counts.offers += 1
        if (message.signal.data.type === 'answer') counts.answers += 1
      }
      io.to(`peer:${message.target}`).emit('signal', { ...message, source: id })
    })
  })
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(port, '127.0.0.1', resolve)
  })
  let closing: ReturnType<typeof io.close> | undefined
  return {
    io,
    joined,
    candidateTypes,
    get directCandidatesDropped() {
      return directCandidatesDropped
    },
    snapshot: () =>
      [...io.of('/').sockets.values()].map(({ handshake }) => ({ ...peers.get(String(handshake.query.id))! })),
    close: () => (closing ??= io.close())
  }
}
