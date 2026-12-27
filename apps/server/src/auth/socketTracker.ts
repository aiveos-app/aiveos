import type { WebSocket } from 'ws'
import type { Config } from '../config.js'
import { verifySession } from './jwt.js'

/**
 * Tracks active WebSocket connections alongside the session token they
 * authenticated with so logout, single-session revocation, or logout-all can
 * close live sockets immediately in standalone and Hub modes alike.
 */
export class SocketSessionTracker {
  readonly #sockets = new Map<WebSocket, string | undefined>()
  #timer: NodeJS.Timeout | undefined

  get size(): number {
    return this.#sockets.size
  }

  track(socket: WebSocket, token: string | undefined): () => void {
    this.#sockets.set(socket, token)
    let removed = false
    const untrack = () => {
      if (removed) return
      removed = true
      this.#sockets.delete(socket)
    }
    socket.once('close', untrack)
    socket.once('error', untrack)
    return untrack
  }

  revokeAll(code = 4401, reason = 'unauthorized'): void {
    for (const socket of [...this.#sockets.keys()]) {
      this.#sockets.delete(socket)
      this.#closeSocket(socket, code, reason)
    }
  }

  revokeToken(predicate: (token: string | undefined) => boolean, code = 4401, reason = 'unauthorized'): void {
    for (const [socket, token] of [...this.#sockets]) {
      if (socket.readyState >= 2) {
        this.#sockets.delete(socket)
        continue
      }
      if (!predicate(token)) continue
      this.#sockets.delete(socket)
      this.#closeSocket(socket, code, reason)
    }
  }

  sweep(isValid: (token: string | undefined) => boolean, code = 4401, reason = 'unauthorized'): void {
    this.revokeToken((token) => !isValid(token), code, reason)
  }

  /**
   * Optional periodic sweep that evicts sockets whose JWT has expired or whose
   * session version/ID was revoked.
   */
  startSweep(config: Config, intervalMs = 5_000): () => void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = setInterval(() => {
      if (config.authDisabled) {
        for (const socket of [...this.#sockets.keys()]) {
          if (socket.readyState >= 2) this.#sockets.delete(socket)
        }
        return
      }
      this.sweep((token) => Boolean(verifySession(config, token)))
    }, intervalMs)
    this.#timer.unref?.()
    return () => this.stopSweep()
  }

  stopSweep(): void {
    if (this.#timer) {
      clearInterval(this.#timer)
      this.#timer = undefined
    }
  }

  dispose(): void {
    this.stopSweep()
    this.#sockets.clear()
  }

  #closeSocket(socket: WebSocket, code: number, reason: string): void {
    try {
      socket.close(code, reason)
    } catch {
      /* socket already closing */
    }
  }
}
