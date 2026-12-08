import type { RunnerSocket } from './runtime'

export interface WorkbenchSocket extends RunnerSocket {
  retire(): void
}

interface LinkSocket extends RunnerSocket {
  close(code?: number, reason?: string): void
}

function readMessage(message: string): { type?: string; clientRequestId?: string; requestId?: string } | undefined {
  try {
    return JSON.parse(message)
  } catch {
    return undefined
  }
}

export function watchWorkbenchSocket(
  path: string,
  source: LinkSocket,
  canRetire: () => boolean = () => true,
  retireLink: () => void = () => source.close(1012, 'runner_transport_upgraded'),
): WorkbenchSocket {
  const terminal = path === '/ws/terminal' || path.startsWith('/ws/terminal?')
  const chat = path === '/ws'
  const pending = new Map<string, number>()
  const terminalPings: (number | null)[] = []
  let requested = false
  let ready = false
  let terminalWrites = 0
  let timer: number | undefined

  const socket: WorkbenchSocket = {
    get readyState() {
      return source.readyState
    },
    onmessage: null,
    onclose: null,
    onerror: null,
    send(message) {
      if (source.readyState !== WebSocket.OPEN) return
      const data = readMessage(message)
      if (chat && typeof data?.clientRequestId === 'string') {
        removeExpiredCommands()
        pending.set(data.clientRequestId, performance.now() + 120_000)
      }
      if (terminal) {
        if (data?.type === 'ping') terminalPings.push(null)
        else terminalWrites++
      }
      source.send(message)
    },
    close() {
      clearTimer()
      source.close()
    },
    retire() {
      requested = true
      schedule()
    },
  }

  function clearTimer() {
    window.clearTimeout(timer)
    timer = undefined
  }

  function removeExpiredCommands() {
    const now = performance.now()
    for (const [id, expiry] of pending) if (expiry <= now) pending.delete(id)
  }

  function shouldRetire() {
    return requested && ready && source.readyState === WebSocket.OPEN && canRetire()
  }

  function switchLink() {
    if (shouldRetire()) retireLink()
  }

  function schedule() {
    if (!shouldRetire() || timer !== undefined) return
    if (!chat && (!terminal || terminalPings.some((checkpoint) => checkpoint !== null))) return
    removeExpiredCommands()
    const expiry = pending.values().next().value
    timer = window.setTimeout(
      () => {
        timer = undefined
        if (!shouldRetire()) return
        if (chat) {
          removeExpiredCommands()
          if (pending.size) schedule()
          else switchLink()
        } else {
          // The pong confirms that all previous input reached the existing PTY.
          terminalPings.push(terminalWrites)
          source.send(JSON.stringify({ type: 'ping' }))
        }
      },
      terminal ? 250 : expiry === undefined ? 0 : Math.max(1, expiry - performance.now()),
    )
  }

  source.onmessage = (event) => {
    const data = typeof event.data === 'string' ? readMessage(event.data) : undefined
    if (terminal && data?.type === 'pong') {
      const checkpoint = terminalPings.shift()
      if (typeof checkpoint === 'number') {
        if (checkpoint === terminalWrites) switchLink()
        else schedule()
        return
      }
    }
    if ((chat && data?.type === 'hello') || (terminal && data?.type === 'ready')) ready = true
    if (
      chat &&
      (data?.type === 'ack' || data?.type === 'nack') &&
      typeof data.requestId === 'string' &&
      pending.delete(data.requestId)
    )
      clearTimer()
    socket.onmessage?.(event)
    schedule()
  }
  source.onclose = (event) => {
    clearTimer()
    socket.onclose?.(event)
  }
  source.onerror = (event) => socket.onerror?.(event)
  return socket
}
