import { createPublicKey, randomBytes, verify } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { MemoChallenge, MemoEnvelope, MemoProof, MemoVaultStatus } from '@aiveos/protocol'
import { memoProofMessage } from '@aiveos/protocol/memos'
import { MemoGrants, type MemoSession } from './grants.js'
import { MemoStoreError } from '@aiveos/protocol/memo-domain'

export function isEncoded(raw: unknown, min: number, max = min): raw is string {
  if (typeof raw !== 'string' || raw.length > Math.ceil(max / 3) * 4 || raw.length % 4) return false
  const size = Buffer.byteLength(raw, 'base64')
  return size >= min && size <= max && /^[a-zA-Z0-9+/]+={0,2}$/.test(raw)
}

function validateEnvelope(raw: MemoEnvelope): MemoEnvelope {
  if (
    raw?.v !== 1 ||
    !isEncoded(raw.vaultId, 16) ||
    !isEncoded(raw.publicKey, 65) ||
    !isEncoded(raw.salt, 16) ||
    !isEncoded(raw.passWrap, 92) ||
    !isEncoded(raw.recoveryWrap, 92) ||
    Object.keys(raw).length !== 6
  )
    throw new MemoStoreError('invalid_memo_envelope')
  parsePublicKey(raw.publicKey)
  return raw
}

function parsePublicKey(value: string) {
  try {
    const point = Buffer.from(value, 'base64')
    if (point[0] !== 4 || point.length !== 65) throw new Error('invalid_point')
    return createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    })
  } catch {
    // Invalid public point
  }
  throw new MemoStoreError('invalid_memo_public_key')
}

interface Challenge {
  nonce: string
  envelope: string | null
  expiresAt: number
}

/** One envelope per database. The Hub holds the public verification key and wrapped keys only. */
export class SealedMemoVault {
  readonly grants = new MemoGrants()
  #challenges = new Map<string, Challenge>()

  constructor(
    private readonly database: () => DatabaseSync,
    private readonly onChange: () => void,
  ) {}

  #envelope(): string | null {
    const row = this.database().prepare('SELECT envelope FROM sealed_vault WHERE id = 1').get()
    if (!row) return null
    if (typeof row.envelope !== 'string') throw new MemoStoreError('memo_encryption_mismatch', 409)
    return row.envelope
  }

  revoke(id?: string) {
    if (id) this.#challenges.delete(id)
    else this.#challenges.clear()
    this.grants.revoke(id)
  }

  get hasPending() {
    for (const [id, entry] of this.#challenges) if (entry.expiresAt <= Date.now()) this.#challenges.delete(id)
    return this.#challenges.size > 0
  }

  challenge(session: MemoSession): MemoChallenge {
    this.grants.check(session)
    const envelope = this.#envelope()
    const nonce = randomBytes(32).toString('base64')
    this.#challenges.delete(session.id)
    if (this.#challenges.size >= 64) {
      const first = this.#challenges.keys().next().value
      if (first) this.#challenges.delete(first)
    }
    this.#challenges.set(session.id, { nonce, envelope, expiresAt: Math.min(session.expiresAt, Date.now() + 60_000) })
    return { nonce, envelope: envelope ? JSON.parse(envelope) : null }
  }

  authorize(session: MemoSession, proof: MemoProof): MemoVaultStatus {
    this.grants.check(session)
    const ticket = this.#challenges.get(session.id)
    this.#challenges.delete(session.id)
    if (
      !ticket ||
      ticket.expiresAt <= Date.now() ||
      ticket.nonce !== proof?.nonce ||
      ticket.envelope !== this.#envelope() ||
      !isEncoded(proof.signature, 64)
    )
      throw new MemoStoreError('invalid_memo_challenge', 403)

    const current: MemoEnvelope | null = ticket.envelope ? JSON.parse(ticket.envelope) : null
    const next = proof.next === undefined ? undefined : validateEnvelope(proof.next)
    const signer = current ?? next
    if (!signer || (next && next.vaultId !== signer.vaultId)) throw new MemoStoreError('invalid_memo_envelope')
    const ok = verify(
      'sha256',
      Buffer.from(memoProofMessage(ticket.nonce, next)),
      { key: parsePublicKey(signer.publicKey), dsaEncoding: 'ieee-p1363' },
      Buffer.from(proof.signature, 'base64'),
    )
    if (!ok) throw new MemoStoreError('invalid_memo_proof', 403)
    if (next) {
      const db = this.database()
      const result = current
        ? db
            .prepare('UPDATE sealed_vault SET envelope=?,updated_at=? WHERE id=1 AND envelope=?')
            .run(JSON.stringify(next), Date.now(), ticket.envelope)
        : db
            .prepare('INSERT INTO sealed_vault (id,updated_at,envelope) VALUES (1,?,?) ON CONFLICT(id) DO NOTHING')
            .run(Date.now(), JSON.stringify(next))
      if (!result.changes) throw new MemoStoreError('memo_vault_already_enabled', 409)
      this.#challenges.clear()
      this.grants.revoke()
      this.onChange()
    }
    this.grants.allow(session)
    return this.status(session)
  }

  assertUnlocked(session: MemoSession) {
    const epoch = this.grants.epoch(session)
    if (!epoch) throw new MemoStoreError('memo_vault_locked', 423)
    return epoch
  }

  status(session: MemoSession): MemoVaultStatus {
    const epoch = this.grants.epoch(session)
    const initialized = Boolean(this.#envelope())
    const count = epoch
      ? this.database()
          .prepare('SELECT COUNT(*) AS n FROM sealed_memos WHERE deleted_at IS NOT NULL AND body IS NOT NULL')
          .get()?.n
      : 0
    return {
      encryption: 'e2ee',
      state: !initialized ? 'uninitialized' : epoch ? 'unlocked' : 'locked',
      initialized,
      locked: !epoch,
      hasRecoveryKey: initialized,
      trashedCount: Number(count),
      ...(epoch ? { vaultEpoch: epoch } : {}),
    }
  }
}
