import type { ClientMessage, ServerMessage } from '@aiveos/protocol'
import { openRunnerSocket } from '../runtime'

export function measureRunnerLatency(scope: string, onSample: (latency: number) => void) {
  const socket = openRunnerSocket(scope, '/ws')
  if (!socket) return () => {}
  let sentAt: number | undefined
  const close = () => {
    clearTimeout(timer)
    socket.onmessage = null
    socket.close()
  }
  const timer = window.setTimeout(close, 5_000)

  socket.onclose = () => clearTimeout(timer)
  socket.onmessage = (event) => {
    let message: ServerMessage
    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }
    // The runner's hello arrives after the Hub has established the tunnel.
    if (message?.type === 'hello' && sentAt === undefined) {
      sentAt = performance.now()
      socket.send(JSON.stringify({ type: 'ping' } satisfies ClientMessage))
    } else if (message?.type === 'pong' && sentAt !== undefined) {
      const latency = Math.round(performance.now() - sentAt)
      close()
      onSample(latency)
    }
  }
  return close
}
