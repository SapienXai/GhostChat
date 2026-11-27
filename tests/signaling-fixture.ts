import { createServer } from 'node:http'
import { Server } from 'socket.io'

export async function startSignaling(port: number) {
  const http = createServer()
  const io = new Server(http, { transports: ['websocket'], allowEIO3: false })
  const joined: string[] = []
  const candidateTypes = new Set<string>()
  io.on('connection', (socket) => {
    const id = String(socket.handshake.query.id)
    void socket.join(`peer:${id}`)
    socket.emit('open', id)
    socket.on('join', async (roomId: string, metadata?: string) => {
      await socket.join(roomId)
      joined.push(roomId)
      socket.to(roomId).emit('join', roomId, id, metadata)
    })
    socket.on('signal', (message) => {
      if (message.signal?.type === 'candidate') {
        const kind = /\styp\s+(\w+)/.exec(message.signal.data.candidate)?.[1]
        if (kind) candidateTypes.add(kind)
      }
      io.to(`peer:${message.target}`).emit('signal', { ...message, source: id })
    })
  })
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(port, '127.0.0.1', resolve)
  })
  let closing: ReturnType<typeof io.close> | undefined
  return { io, joined, candidateTypes, close: () => (closing ??= io.close()) }
}
