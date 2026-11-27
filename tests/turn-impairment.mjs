import { createSocket } from 'node:dgram'
import process from 'node:process'

const [relayPort, proxyPort, offset = 0] = process.argv.slice(2).map(Number)
const proxy = createSocket('udp4')
const clients = new Map()
const counts = { toTurn: { received: 0, dropped: 0 }, fromTurn: { received: 0, dropped: 0 } }

function forward(direction, send) {
  const count = counts[direction]
  count.received++
  if ((count.received + offset) % 13 === 0) {
    count.dropped++
    return
  }
  setTimeout(send, 45)
}

proxy.on('message', (packet, { port, address }) => {
  let client = clients.get(port)
  if (!client) {
    client = createSocket('udp4')
    client.on('message', (reply) => forward('fromTurn', () => proxy.send(reply, port, address)))
    clients.set(port, client)
  }
  forward('toTurn', () => client.send(packet, relayPort, '127.0.0.1'))
})

proxy.bind(proxyPort, '127.0.0.1')
process.once('SIGTERM', () => {
  console.log(JSON.stringify({ impairment: counts }))
  process.exit(0)
})
