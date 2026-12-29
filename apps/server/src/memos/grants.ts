import { randomBytes } from 'node:crypto'
import { MemoStoreError } from '@aiveos/protocol/memo-domain'

const MAX_UNLOCKED_SESSIONS = 64

/** Supplied by the authenticating host on every request. Never accept an ID from a memo payload. */
export interface MemoSession {
  id: string
  expiresAt: number
}

export class MemoGrants {
  #grants = new Map<string, { epoch: string; expiresAt: number }>()
  #expiryTimer?: NodeJS.Timeout

  get active() {
    return this.#grants.size > 0
  }

  check(session: MemoSession) {
    if (!session?.id || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) {
      throw new MemoStoreError('unauthorized', 401)
    }
  }

  #scheduleExpiry() {
    clearTimeout(this.#expiryTimer)
    if (!this.#grants.size) {
      return
    }
    const next = Math.min(...Array.from(this.#grants.values(), (grant) => grant.expiresAt))
    this.#expiryTimer = setTimeout(
      () => {
        for (const [id, grant] of this.#grants) if (grant.expiresAt <= Date.now()) this.#grants.delete(id)
        this.#scheduleExpiry()
      },
      Math.min(2_147_483_647, Math.max(1, next - Date.now())),
    )
    this.#expiryTimer.unref()
  }

  revoke(id?: string) {
    if (id === undefined) this.#grants.clear()
    else this.#grants.delete(id)
    this.#scheduleExpiry()
  }

  epoch(session: MemoSession) {
    this.check(session)
    const grant = this.#grants.get(session.id)
    if (grant && grant.expiresAt <= Date.now()) {
      this.revoke(session.id)
      return undefined
    }
    return grant?.epoch
  }

  allow(session: MemoSession) {
    this.check(session)
    this.#grants.delete(session.id)
    if (this.#grants.size >= MAX_UNLOCKED_SESSIONS) {
      const oldest = this.#grants.keys().next().value
      if (oldest) this.#grants.delete(oldest)
    }
    this.#grants.set(session.id, { epoch: randomBytes(16).toString('hex'), expiresAt: session.expiresAt })
    this.#scheduleExpiry()
  }
}
