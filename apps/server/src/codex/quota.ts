import type { AccountQuota } from '@aiveos/protocol'

type WindowUsage = { usedPercent: number; windowDurationMins?: number | null; resetsAt?: number | null }
type Limits = { limitId?: string | null; primary?: WindowUsage | null; secondary?: WindowUsage | null }
type Response = { rateLimits?: Limits; rateLimitsByLimitId?: Record<string, Limits> | null }

export class CodexQuota {
  #snapshot: AccountQuota | null = null
  #expires = 0
  #pending?: Promise<AccountQuota | null>
  constructor(private fetchLimits: () => Promise<Response>) {}

  clear() {
    this.#snapshot = null
    this.#expires = 0
    this.#pending = undefined
  }

  update(limits?: Limits) {
    // Model-specific notifications must not replace the account-wide meter.
    if (!limits || (limits.limitId && limits.limitId !== 'codex')) return
    const windows: AccountQuota['windows'] = []
    for (const w of [limits.primary, limits.secondary]) {
      if (!w || !Number.isFinite(w.usedPercent)) continue
      windows.push({
        remaining: Math.max(0, Math.min(100, Math.round(100 - w.usedPercent))),
        minutes: w.windowDurationMins || undefined,
        resetsAt: w.resetsAt ? w.resetsAt * 1000 : undefined,
      })
    }
    this.clear()
    const now = Date.now()
    if (windows.length) this.#snapshot = { updatedAt: now, windows }
    this.#expires = Math.min(
      now + 15 * 60_000,
      ...windows.map((w) => (w.resetsAt && w.resetsAt > now ? w.resetsAt : Infinity)),
    )
  }

  async read(refresh: boolean): Promise<AccountQuota | null> {
    if (this.#pending) return this.#pending
    if (!refresh && Date.now() < this.#expires) return this.#snapshot
    // A login change or a newer push can supersede an in-flight RPC.
    const pending = Promise.resolve()
      .then(() => this.fetchLimits())
      .then(
        (result) => {
          if (pending === this.#pending) {
            this.clear()
            this.update(result.rateLimitsByLimitId?.codex ?? result.rateLimits ?? {})
          }
          return this.#snapshot
        },
        () => {
          if (pending === this.#pending) {
            this.#pending = undefined
            this.#expires = Date.now() + 60_000
            if (this.#snapshot) this.#snapshot = { ...this.#snapshot, stale: true }
          }
          return this.#snapshot
        },
      )
    this.#pending = pending
    return pending
  }
}
