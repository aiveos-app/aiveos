import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'

// Only authenticated control sockets can grant a renewal. A normal WS auto-pong
// echoes the challenge and cannot authorize a peer. Count transit time against TTL.
export class PeerLeases {
  private readonly entries = new Map<
    string,
    { close: () => void; expires: number; timer?: NodeJS.Timeout; nonce?: string; sent: number }
  >()
  private socket?: WebSocket
  constructor(
    private readonly ttl: number,
    private readonly interval: number,
  ) {}

  bind(socket: WebSocket) {
    this.socket = socket
    const renew = () => {
      for (const id of this.entries.keys()) this.challenge(id)
    }
    socket.on('open', renew)
    const timer = setInterval(renew, this.interval).unref()
    socket.on('pong', (data) => {
      if (socket !== this.socket) return
      const [action, id, nonce] = data.toString().split(':')
      const entry = this.entries.get(id)
      if (!entry || !nonce || nonce !== entry.nonce || (action !== 'grant' && action !== 'deny')) return
      entry.nonce = undefined
      const now = Date.now()
      if (action === 'deny' || (entry.expires && entry.expires <= now) || entry.sent + this.ttl <= now) {
        entry.close()
        return
      }
      entry.expires = entry.sent + this.ttl
      clearTimeout(entry.timer)
      entry.timer = setTimeout(entry.close, entry.expires - now).unref()
    })
    socket.once('close', () => {
      clearInterval(timer)
      if (socket === this.socket) this.socket = undefined
    })
  }

  start(id: string, close: () => void) {
    if (this.entries.has(id)) return
    this.entries.set(id, { close, expires: 0, sent: 0, timer: setTimeout(close, this.ttl).unref() })
    this.challenge(id)
  }

  private challenge(id: string) {
    const entry = this.entries.get(id)
    if (!entry || this.socket?.readyState !== WebSocket.OPEN) return
    entry.sent = Date.now()
    entry.nonce = randomUUID()
    this.socket.ping('lease:' + id + ':' + entry.nonce)
  }

  valid(id: string) {
    return (this.entries.get(id)?.expires ?? 0) > Date.now()
  }

  remove(id: string) {
    clearTimeout(this.entries.get(id)?.timer)
    this.entries.delete(id)
  }
}
