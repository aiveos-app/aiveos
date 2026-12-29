import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MemoEnvelope } from '@aiveos/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoStore, memoProofMessage } from './routes.js'

const encoded = (size: number) => randomBytes(size).toString('base64')
const a = { id: 'first', expiresAt: Date.now() + 3600_000 }
const b = { ...a, id: 'second' }
function keys(vaultId = encoded(16)) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const point = pair.publicKey.export({ format: 'jwk' })
  const envelope: MemoEnvelope = {
    v: 1,
    vaultId,
    publicKey: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(point.x as string, 'base64url'),
      Buffer.from(point.y as string, 'base64url'),
    ]).toString('base64'),
    salt: encoded(16),
    passWrap: encoded(92),
    recoveryWrap: encoded(92),
  }
  function proof(nonce: string, next?: MemoEnvelope) {
    const signature = sign('sha256', Buffer.from(memoProofMessage(nonce, next)), {
      key: pair.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64')
    return { nonce, signature, next }
  }
  return { envelope, proof }
}
function row() {
  return { id: `memo_${randomBytes(16).toString('hex')}`, version: 1, summary: encoded(123), body: encoded(1000) }
}

describe('client-encrypted memo vault', () => {
  const stores: MemoStore[] = []
  const dirs: string[] = []
  afterEach(() => {
    vi.useRealTimers()
    for (const store of stores.splice(0)) store.close()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })
  function open(dir?: string) {
    const store = new MemoStore(dir)
    stores.push(store)
    return store
  }
  function setup(dir?: string) {
    const store = open(dir)
    const sealed = store
    const vault = sealed.vault
    const first = keys()
    vault.authorize(a, first.proof(vault.challenge(a).nonce, first.envelope))
    return { store, sealed, vault, first }
  }

  it('binds single-use proofs to the login, rejects tampering and invalidates pending challenges on rotation', () => {
    const { sealed, vault, first } = setup()
    expect(sealed.index(a).vault).toMatchObject({ encryption: 'e2ee', locked: false })
    expect(sealed.index(a).vault.cacheKey).toBeUndefined()
    expect(sealed.index(b).vault.locked).toBe(true)
    expect(() => sealed.sync(b, 0, 1)).toThrow('memo_vault_locked')
    const proof = first.proof(vault.challenge(b).nonce)
    expect(() => vault.authorize(a, proof)).toThrow('invalid_memo_challenge')
    vault.authorize(b, proof)
    expect(() => vault.authorize(b, proof)).toThrow('invalid_memo_challenge')
    const next = keys(first.envelope.vaultId)
    const change = first.proof(vault.challenge(a).nonce, next.envelope)
    expect(() => vault.authorize(a, { ...change, next: { ...next.envelope, salt: encoded(16) } })).toThrow(
      'invalid_memo_proof',
    )
    const pending = first.proof(vault.challenge(b).nonce)
    vault.authorize(a, first.proof(vault.challenge(a).nonce, next.envelope))
    expect(() => vault.authorize(b, pending)).toThrow('invalid_memo_challenge')
    expect(() => vault.authorize(b, first.proof(vault.challenge(b).nonce))).toThrow('invalid_memo_proof')
    expect(vault.status(b).locked).toBe(true)
    vault.authorize(b, next.proof(vault.challenge(b).nonce))
    vault.revoke(a.id)
    expect(vault.status(a).locked).toBe(true)
    expect(vault.status(b).locked).toBe(false)
  })

  it('expires challenges and login grants and clears pending unlocks at logout', () => {
    vi.useFakeTimers()
    const { store, first, vault } = setup()
    const pending = first.proof(vault.challenge(b).nonce)
    store.revokeSession(b.id)
    expect(() => vault.authorize(b, pending)).toThrow('invalid_memo_challenge')
    const expired = first.proof(vault.challenge(b).nonce)
    vi.advanceTimersByTime(60001)
    expect(() => vault.authorize(b, expired)).toThrow('invalid_memo_challenge')
    vi.advanceTimersByTime(3600_000)
    expect(store.hasGrants).toBe(false)
    expect(() => vault.status(a)).toThrow('unauthorized')
  })

  it('keeps one format across restart, stores ciphertext, isolates live grants and resumes dormant stores', () => {
    const dir = mkdtempSync(join(tmpdir(), 'memo-sealed-'))
    dirs.push(dir)
    const { store, sealed, vault, first } = setup(dir)
    const item = row()
    sealed.write(a, [item])
    expect(readdirSync(join(dir, 'memo-backups'))).toHaveLength(1)
    const epoch = vault.status(a).vaultEpoch
    expect(store.suspend()).toBe(true)
    expect(vault.status(a).vaultEpoch).toBe(epoch)
    expect(() => sealed.read(b, [item.id])).toThrow('memo_vault_locked')
    store.close()
    const reopened = open(dir)
    expect(reopened.index(a).vault.encryption).toBe('e2ee')
    expect(reopened.index(a).vault.locked).toBe(true)
    const challenge = reopened.vault.challenge(b)
    expect(challenge.envelope).toEqual(first.envelope)
    reopened.vault.authorize(b, first.proof(challenge.nonce))
    expect(reopened.read(b, [item.id])).toMatchObject([item])
  })

  it('paginates encrypted summaries, rejects plaintext, protects batch conflicts and synchronizes trash', () => {
    const { sealed } = setup()
    const first = row()
    const second = row()
    expect(() => sealed.write(a, [{ ...first, body: 'plain text' }])).toThrow('invalid_sealed_memo')
    expect(() => sealed.write(a, [{ ...first, ...{ title: 'oops' } }])).toThrow('invalid_sealed_memo')
    sealed.write(a, [first, second])
    const page = sealed.sync(a, 0, 1)
    expect(page).toMatchObject({ latestSeq: 1, hasMore: true, changes: [{ id: first.id, summary: first.summary }] })
    expect(page.changes[0]).not.toHaveProperty('body')
    expect(sealed.sync(a, 1, 500)).toMatchObject({ latestSeq: 2, hasMore: false })
    const another = row()
    expect(() => sealed.write(a, [another, first])).toThrow('memo_version_conflict')
    expect(sealed.read(a, [another.id])).toHaveLength(0)
    sealed.write(a, [{ ...first, body: encoded(240), version: 2 }])
    sealed.trash(a, first.id, 'delete')
    expect(sealed.index(a)).toMatchObject({ total: 1, trashed: 1, latestSeq: 4 })
    sealed.trash(a, first.id, 'restore')
    expect(sealed.index(a)).toMatchObject({ total: 2, trashed: 0, latestSeq: 5 })
    sealed.trash(a, second.id, 'delete')
    expect(sealed.emptyTrash(a).deleted).toBe(1)
    expect(sealed.sync(a, 5, 500).changes).toMatchObject([{ id: second.id, summary: null }])
    expect(sealed.read(a, [second.id])).toHaveLength(0)
    expect(() => sealed.trash(b, first.id, 'purge')).toThrow('memo_vault_locked')
    sealed.trash(a, first.id, 'purge')
    expect(sealed.index(a)).toMatchObject({ total: 0, trashed: 0, latestSeq: 8 })
  })
})
