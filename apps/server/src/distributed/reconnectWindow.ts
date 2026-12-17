import { RunnerOfflineError, type RunnerTunnel } from './tunnel.js'
import { MAX_CHANNELS } from './wire.js'

// One deadline per disconnect, shared by all reads for this runner.
export class ReconnectWindow {
  private timer?: NodeJS.Timeout
  private waiting = new Set<(tunnel?: RunnerTunnel) => void>()

  start() {
    if (!this.timer) this.timer = setTimeout(() => this.finish(), 3000).unref()
  }

  wait(signal?: AbortSignal): Promise<RunnerTunnel> {
    signal?.throwIfAborted()
    if (!this.timer) return Promise.reject(new RunnerOfflineError())
    if (this.waiting.size >= MAX_CHANNELS)
      return Promise.reject(Object.assign(new Error('runner_busy'), { statusCode: 429 }))
    return new Promise((resolve, reject) => {
      const done = (tunnel?: RunnerTunnel) => {
        this.waiting.delete(done)
        signal?.removeEventListener('abort', abort)
        if (tunnel) resolve(tunnel)
        else reject(signal?.reason ?? new RunnerOfflineError())
      }
      const abort = () => done()
      this.waiting.add(done)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  finish(tunnel?: RunnerTunnel) {
    clearTimeout(this.timer)
    this.timer = undefined
    for (const done of this.waiting) done(tunnel)
  }
}
