import type { MemoChallenge, MemoIndexResponse, MemoEnvelope, SealedMemoRow } from '@aiveos/protocol'
import { memoProofMessage } from '@aiveos/protocol/memos'
import { argon2id } from 'hash-wasm'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { ApiError, type RunnerRequestFn } from './apiClient/http'
import { createMemosApi } from './apiClient/memos'
import { type ArchiveJob, processMemoArchive } from './memoArchive'
import { runMemoArchive } from './memoArchiveClient'
import { transferMemoFile } from './memoBackupIO'
import { decode, encode, webCipher, type Bytes } from './memoCipher'
import { openMemo, prepareMemoProof, sealMemo, verifyMemoPassphrase } from './memoCrypto'
import { httpCipher } from './memoHttpCipher'
import { saveMemoDraft } from './memoDrafts'
import { acknowledgeMemoHttp, applyMemoPolicy, authorizeMemo, clearMemoSecrets, sealedApi } from './memoProtection'
import { invalidateMemoSession } from './memoSession'
import { configureWorkbench } from './runtime'
import { createSealedMemos } from './sealedMemos'
import { extractMemoConflict } from './memoStoreHelpers'

vi.mock('./memoArchiveClient', () => ({
  runMemoArchive: vi.fn(async (job: ArchiveJob, signal: AbortSignal) => {
    signal.throwIfAborted()
    const result = await processMemoArchive(job)
    if ('error' in result) throw new Error(result.error)
    return result.blob
  }),
}))

const random = (length = 32) => crypto.getRandomValues(new Uint8Array(length))
const challenge = (envelope?: MemoEnvelope): MemoChallenge => ({ nonce: encode(random()), envelope: envelope ?? null })
const signal = new AbortController().signal
const passphrase = 'Fixture-Autumn-2026'
const rotated = 'Fourth-Language-2026'

class KdfWorker {
  onmessage?: (event: { data: Bytes }) => void
  async postMessage({ passphrase, salt }: { passphrase: string; salt: Bytes }) {
    const data = await argon2id({
      password: passphrase,
      salt,
      parallelism: 4,
      iterations: 3,
      memorySize: 65536,
      hashLength: 32,
      outputType: 'binary',
    })
    this.onmessage?.({ data: new Uint8Array(data) })
  }
  terminate() {}
}

beforeEach(() => vi.stubGlobal('Worker', KdfWorker))
afterEach(() => {
  clearMemoSecrets(true)
  configureWorkbench({})
  vi.unstubAllGlobals()
})

describe('one client-encrypted vault', () => {
  it('supports both directions, recovery, key rotation and authenticated record boundaries', async () => {
    const initial = await prepareMemoProof(webCipher, challenge(), 'setup', '', passphrase, signal)
    const original = initial.proof.next
    if (!original) throw new Error('missing envelope')
    expect(JSON.stringify(initial.proof)).not.toContain(passphrase)
    expect(JSON.stringify(initial.proof)).not.toContain(initial.recoveryKey)
    const ref = { id: 'memo_A', version: 3 }
    const text = '私人内容 🧩'
    const ct = await sealMemo(initial.keys, ref, 'body', text)
    const other = await prepareMemoProof(httpCipher, challenge(original), 'unlock', passphrase, '', signal)
    await verifyMemoPassphrase(httpCipher, original, passphrase, signal)
    await expect(verifyMemoPassphrase(httpCipher, original, rotated, signal)).rejects.toMatchObject({
      code: 'invalid_passphrase',
    })
    const key = await crypto.subtle.importKey(
      'raw',
      decode(original.publicKey),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      decode(other.proof.signature),
      new TextEncoder().encode(memoProofMessage(other.proof.nonce)),
    )
    expect(valid).toBe(true)
    expect(await openMemo(other.keys, ref, 'body', ct)).toBe(text)
    expect(await sealMemo(other.keys, ref, 'body', text)).not.toBe(ct)
    for (const changed of [
      { ...ref, id: 'memo_B' },
      { ...ref, version: 4 },
    ]) {
      await expect(openMemo(other.keys, changed, 'body', ct)).rejects.toMatchObject({ code: 'invalid_memo_ciphertext' })
    }
    await expect(openMemo(other.keys, ref, 'summary', ct)).rejects.toMatchObject({ code: 'invalid_memo_ciphertext' })
    const corrupted = decode(ct)
    corrupted[13] ^= 1
    await expect(openMemo(initial.keys, ref, 'body', encode(corrupted))).rejects.toMatchObject({
      code: 'invalid_memo_ciphertext',
    })
    const reset = await prepareMemoProof(
      httpCipher,
      challenge(original),
      'recover',
      initial.recoveryKey,
      rotated,
      signal,
    )
    expect(reset.proof.next?.publicKey).not.toBe(original.publicKey)
    expect(reset.proof.next?.vaultId).toBe(original.vaultId)
    const unlocked = await prepareMemoProof(webCipher, challenge(reset.proof.next), 'unlock', rotated, '', signal)
    expect(await openMemo(unlocked.keys, ref, 'body', ct)).toBe(text)
    await expect(
      prepareMemoProof(webCipher, challenge(reset.proof.next), 'unlock', passphrase, '', signal),
    ).rejects.toMatchObject({ code: 'invalid_passphrase' })
    await expect(
      prepareMemoProof(webCipher, challenge(reset.proof.next), 'recover', initial.recoveryKey, rotated, signal),
    ).rejects.toMatchObject({ code: 'invalid_recovery_key' })
    const changed = await prepareMemoProof(
      webCipher,
      challenge(reset.proof.next),
      'change',
      rotated,
      passphrase,
      signal,
    )
    const restored = await prepareMemoProof(httpCipher, challenge(changed.proof.next), 'unlock', passphrase, '', signal)
    expect(await openMemo(restored.keys, ref, 'body', ct)).toBe(text)
  }, 15000)

  it.each([
    'http://192.168.1.10:4600/',
    'http://memos.example.test/',
    'http://203.0.113.15:4600',
    'http://[2001:db8::10]:4600',
  ])('requires acknowledgement at %s and never falls back for secure-only hosts', async (url) => {
    vi.stubGlobal('isSecureContext', false)
    vi.stubGlobal('location', new URL(url))
    const res: MemoIndexResponse = {
      vault: {
        state: 'uninitialized',
        encryption: 'e2ee',
        httpCompat: true,
        locked: true,
        initialized: false,
        hasRecoveryKey: false,
      },
      total: 0,
      byTargetKey: {},
      trashed: 0,
      latestSeq: 0,
    }
    const request = vi.fn().mockRejectedValue(new Error('test_challenge'))
    expect(applyMemoPolicy(res).vault).toMatchObject({ httpCompat: true, blocked: undefined })
    await expect(authorizeMemo(request, 'setup', '', passphrase)).rejects.toMatchObject({
      code: 'memo_encryption_mismatch',
    })
    expect(request).not.toHaveBeenCalled()
    acknowledgeMemoHttp()
    await expect(authorizeMemo(request, 'setup', '', passphrase)).rejects.toThrow('test_challenge')
    expect(request).toHaveBeenCalledExactlyOnceWith('/api/memos/sealed/challenge', { method: 'POST' })
    configureWorkbench({ secureMemosOnly: true })
    expect(applyMemoPolicy(res).vault.blocked).toBe('secure_context_required')
    acknowledgeMemoHttp()
    await expect(authorizeMemo(request, 'unlock', passphrase)).rejects.toMatchObject({
      code: 'memo_encryption_mismatch',
    })
    vi.stubGlobal('isSecureContext', true)
    expect(applyMemoPolicy(res).vault.blocked).toBe('secure_context_required')
    configureWorkbench({})
    expect(applyMemoPolicy({ ...res, vault: { ...res.vault, httpCompat: false } }).vault.blocked).toBe(
      'secure_context_required',
    )
    expect(applyMemoPolicy(res).vault.httpCompat).toBe(true)
    vi.stubGlobal('crypto', { getRandomValues: undefined })
    expect(applyMemoPolicy(res).vault.blocked).toBe('secure_context_required')
  })

  it.each(['https://example.org/', 'http://localhost/', 'http://127.0.0.1/', 'http://[::1]/'])(
    'keeps Web Crypto at %s and requires local keys',
    (url) => {
      vi.stubGlobal('isSecureContext', true)
      vi.stubGlobal('location', new URL(url))
      const res: MemoIndexResponse = {
        vault: {
          state: 'locked',
          encryption: 'e2ee',
          httpCompat: true,
          initialized: true,
          locked: true,
          hasRecoveryKey: true,
        },
        total: 0,
        byTargetKey: {},
        trashed: 0,
        latestSeq: 0,
      }
      expect(applyMemoPolicy(res).vault).toMatchObject({ httpCompat: false, blocked: undefined })
      expect(
        applyMemoPolicy({
          ...res,
          vault: { ...res.vault, locked: false, state: 'unlocked', initialized: true, vaultEpoch: 'foreign' },
        }).vault.locked,
      ).toBe(true)
      expect(applyMemoPolicy({ ...res, vault: { ...res.vault, encryption: undefined } }).vault.blocked).toBe(
        'untrusted_origin',
      )
    },
  )

  async function vaultFixture() {
    const requests: string[] = []
    let loseResponse = false
    let seq = 0
    const rows = new Map<string, SealedMemoRow>()
    const transport: RunnerRequestFn = async <T>(path: string, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(path, 'https://hub.example')
      requests.push(path + (init?.body ?? ''))
      const body = JSON.parse(String(init?.body ?? '{}'))
      switch (pathname.split('/').pop()) {
        case 'sync':
          return {
            changes: [...rows.values()].filter((row) => row.syncSeq > Number(searchParams.get('sinceSeq'))),
            hasMore: false,
            latestSeq: seq,
            vaultEpoch: 'session',
          } as T
        case 'read':
          return { rows: body.ids.flatMap((id: string) => rows.get(id) ?? []) } as T
        case 'write': {
          const result = {
            saved: body.rows.map((row: SealedMemoRow) => {
              const current = rows.get(row.id)
              if (current && current.version !== row.version - 1)
                throw new ApiError('conflict', 409, 'memo_version_conflict', { current })
              const syncSeq = ++seq
              rows.set(row.id, { ...row, syncSeq, deletedAt: null })
              return { id: row.id, syncSeq }
            }),
          }
          if (loseResponse) {
            loseResponse = false
            throw new TypeError('Failed to fetch')
          }
          return result as T
        }
        case 'trash': {
          const current = rows.get(body.id)
          if (current)
            rows.set(current.id, { ...current, deletedAt: body.action === 'restore' ? null : 123, syncSeq: ++seq })
          return { ok: true } as T
        }
        default:
          throw new Error('unexpected_memo_request')
      }
    }
    const master = random()
    const http = createSealedMemos(
      transport,
      { vaultId: 'id', data: await httpCipher.aes(master), cipher: httpCipher },
      'session',
    )
    const web = createSealedMemos(
      transport,
      { vaultId: 'id', data: await webCipher.aes(master), cipher: webCipher },
      'session',
    )
    return { web, http, transport, requests, dropNextResponse: () => (loseResponse = true) }
  }

  async function unlockedFixture(password = passphrase) {
    vi.stubGlobal('isSecureContext', true)
    const download = vi.fn()
    configureWorkbench({ download })
    const { transport, requests } = await vaultFixture()
    let envelope: MemoEnvelope | undefined
    const send: RunnerRequestFn = async <T>(path: string, init?: RequestInit) => {
      if (path.endsWith('/challenge')) return challenge(envelope) as T
      if (path.endsWith('/authorize')) {
        const proof = JSON.parse(String(init?.body))
        envelope = proof.next ?? envelope
        return { status: { encryption: 'e2ee', vaultEpoch: 'session', locked: false } } as T
      }
      return transport<T>(path, init)
    }
    applyMemoPolicy({
      vault: { state: 'uninitialized', encryption: 'e2ee', locked: true, initialized: false, hasRecoveryKey: false },
      total: 0,
      trashed: 0,
      byTargetKey: {},
      latestSeq: 0,
    })
    const api = createMemosApi(send)
    await api.enableMemoVault({ passphrase: password })
    return { api, download, requests }
  }

  it('checks each file before reading, writing or downloading and leaves the unlocked client intact', async () => {
    const { api, download, requests } = await unlockedFixture()
    const current = sealedApi()
    expect(current).not.toHaveProperty('exportJsonl')
    const file = new File(['not-a-backup'], 'fixture.zip')
    const invalid = { code: 'invalid_passphrase' }
    vi.mocked(runMemoArchive).mockClear()
    await expect(transferMemoFile({ kind: 'import', file }, rotated, signal)).rejects.toMatchObject(invalid)
    await expect(transferMemoFile({ kind: 'export' }, rotated, signal)).rejects.toMatchObject(invalid)
    expect(runMemoArchive).not.toHaveBeenCalled()
    expect(requests).toEqual([])
    expect(download).not.toHaveBeenCalled()
    for (const name of ['old.jsonl', 'old.json', 'old.ndjson']) {
      const request = { kind: 'import' as const, file: new File(['{}'], name) }
      await expect(transferMemoFile(request, passphrase, signal)).rejects.toThrow('.zip')
    }
    expect(runMemoArchive).not.toHaveBeenCalled()
    await api.createMemo({ content: 'imported-secret', target: { type: 'global' } })
    await transferMemoFile({ kind: 'export' }, ` ${passphrase} `, signal)
    const { blob, filename } = download.mock.calls[0][0]
    expect(filename).toMatch(/^aiveos-memos-.*\.zip$/)
    expect(blob.type).toBe('application/zip')
    expect(await blob.text()).not.toContain('imported-secret')
    await expect(transferMemoFile({ kind: 'export' }, rotated, signal)).rejects.toMatchObject(invalid)
    expect(download).toHaveBeenCalledTimes(1)
    expect(sealedApi()).toBe(current)
    expect(requests.join('')).not.toMatch(/secret|Autumn|Fourth/)

    const restore = { kind: 'import' as const, file: new File([blob], filename) }
    await expect(transferMemoFile(restore, passphrase, signal)).resolves.toContain('新增 0 条')
    const other = await unlockedFixture(rotated)
    await expect(transferMemoFile(restore, passphrase, signal, undefined, passphrase)).rejects.toMatchObject(invalid)
    await expect(transferMemoFile(restore, rotated, signal)).rejects.toThrow('备份口令')
    expect(other.requests).toEqual([])
    await expect(transferMemoFile(restore, rotated, signal, undefined, passphrase)).resolves.toContain('新增 1 条')
    expect((await other.api.memos()).data[0].content).toBe('imported-secret')
    expect(other.requests.join('')).not.toMatch(/secret|Autumn|Fourth/)
  }, 15000)

  it('rejects canceled and stale operations and accepts only the rotated password', async () => {
    const { api, download } = await unlockedFixture()
    const request = { kind: 'export' as const }
    const cancel = new AbortController()
    const canceled = transferMemoFile(request, passphrase, cancel.signal)
    cancel.abort()
    await expect(canceled).rejects.toMatchObject({ name: 'AbortError' })
    const pending = transferMemoFile(request, passphrase, signal)
    invalidateMemoSession()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await api.changeMemoPassphrase({ currentPassphrase: passphrase, newPassphrase: rotated })
    await expect(transferMemoFile(request, passphrase, signal)).rejects.toMatchObject({ code: 'invalid_passphrase' })
    expect(download).not.toHaveBeenCalled()
    await transferMemoFile(request, rotated, signal)
    clearMemoSecrets()
    await expect(transferMemoFile(request, rotated, signal)).rejects.toMatchObject({ code: 'memo_vault_locked' })
    expect(download).toHaveBeenCalledTimes(1)
  }, 15000)

  it('serializes an autosave and pin on one client without reverting the text', async () => {
    const { web } = await vaultFixture()
    const { memo } = await web.createMemo({ target: { type: 'global' }, content: 'before' })
    await Promise.all([
      web.updateMemo(memo.id, { content: 'after', expectedVersion: 1 }),
      web.updateMemo(memo.id, { pinned: true }),
    ])
    expect((await web.memo(memo.id)).memo).toMatchObject({ content: 'after', pinned: true, version: 3 })
  })

  it('recognizes an already committed autosave on retry without writing another version', async () => {
    const { web, requests } = await vaultFixture()
    const { memo } = await web.createMemo({ target: { type: 'global' }, content: 'before' })
    const patch = { title: null, content: 'after', expectedVersion: 1 }
    const saved = await web.updateMemo(memo.id, patch)
    await expect(web.updateMemo(memo.id, patch)).resolves.toEqual(saved)
    expect(requests.filter((request) => request.startsWith('/api/memos/sealed/write'))).toHaveLength(2)
  })

  it('recovers a lost write response and keeps typing on the acknowledged version', async () => {
    const { web, dropNextResponse } = await vaultFixture()
    const { memo } = await web.createMemo({ target: { type: 'global' }, content: 'before' })
    const patch = { title: 'draft', content: 'after', expectedVersion: 1 }
    dropNextResponse()
    await expect(web.updateMemo(memo.id, patch)).rejects.toThrow('Failed to fetch')
    await expect(web.updateMemo(memo.id, patch)).resolves.toMatchObject({ memo: { version: 2, content: 'after' } })
    const saved = await web.updateMemo(memo.id, { ...patch, content: 'more', expectedVersion: 2 })
    expect(saved.memo).toMatchObject({ content: 'more', version: 3 })
  })

  it('retries a draft after a pin but never replaces different text or a newer explicit resolution', async () => {
    const { web, http } = await vaultFixture()
    const { memo } = await web.createMemo({ target: { type: 'global' }, content: 'before' })
    const update = async (...args: Parameters<typeof web.updateMemo>) => (await web.updateMemo(...args)).memo
    const base = { title: '', content: 'before', version: 1 }
    const draft = { title: 'note', content: 'after' }
    await web.updateMemo(memo.id, { pinned: true })
    const saved = await saveMemoDraft(update, memo.id, base, draft)
    expect(saved).toMatchObject({ ...draft, pinned: true, version: 3 })
    await http.updateMemo(memo.id, { title: 'other', expectedVersion: 3 })
    await expect(saveMemoDraft(update, memo.id, { ...draft, version: 3 }, base)).rejects.toMatchObject({
      details: { memo: { title: 'other', version: 4 } },
    })
    await http.updateMemo(memo.id, { title: 'note', expectedVersion: 4 })
    await expect(saveMemoDraft(update, memo.id, { ...draft, version: 3 }, base, 4)).rejects.toMatchObject({
      details: { memo: { title: 'note', version: 5 } },
    })
    expect((await http.memo(memo.id)).memo).toMatchObject({ ...draft, version: 5 })
  })

  it('retains the conflicting version for explicit resolution without overwriting a later edit', async () => {
    const { web, http } = await vaultFixture()
    const { memo } = await web.createMemo({ target: { type: 'global' }, content: 'before' })
    await http.updateMemo(memo.id, { content: 'elsewhere', pinned: true, expectedVersion: 1 })
    await expect(web.updateMemo(memo.id, { content: 'draft', expectedVersion: 1 })).rejects.toMatchObject({
      details: { memo: { version: 2, content: 'elsewhere' } },
    })
    await http.updateMemo(memo.id, { content: 'newer', expectedVersion: 2 })
    await expect(web.updateMemo(memo.id, { content: 'draft', expectedVersion: 2 })).rejects.toMatchObject({
      details: { memo: { version: 3, content: 'newer' } },
    })
    const accepted = await web.updateMemo(memo.id, { content: 'draft', expectedVersion: 3 })
    expect(accepted.memo).toMatchObject({ content: 'draft', pinned: true, version: 4 })
  })

  it('handles deep search, target filters, conflicts, trash, import deduplication and JSONL export without plaintext requests', async () => {
    const { web, http, requests } = await vaultFixture()
    const target = { type: 'project' as const, runnerId: 'private-runner', projectPath: '/private-project' }
    const content = `Intro\n${'more '.repeat(500)}deep-needle #private-tag`
    const { memo } = await http.createMemo({
      target,
      title: 'secret-title',
      content,
      targetSnapshot: { projectName: 'snapshot-secret' },
    })
    expect((await web.memoSummaries({ q: 'deep-needle', tag: 'private-tag' })).total).toBe(1)
    expect((await web.cascadeMemos(target)).project[0]).toEqual(memo)
    expect((await web.importMemos({ memos: [{ content, title: 'secret-title', target }] })).skipped).toBe(1)
    expect((await web.importMemos({ memos: [{ content: 'another-secret' }] })).imported).toBe(1)
    const edited = await http.updateMemo(memo.id, { title: 'edited-private', expectedVersion: 1 })
    const error = await web.updateMemo(memo.id, { pinned: true, expectedVersion: 1 }).catch((err: unknown) => err)
    expect(extractMemoConflict(error)).toEqual(edited.memo)
    await web.deleteMemo(memo.id)
    expect((await http.memos({ trashed: true })).data[0].title).toBe('edited-private')
    expect((await http.memos()).data).toHaveLength(1)
    await http.restoreMemo(memo.id)
    const jsonl = await (await web.exportJsonl()).text()
    expect(jsonl).toContain('edited-private')
    expect(jsonl).toContain('another-secret')
    expect(requests.join('')).not.toMatch(/private|secret|deep-needle/)
  })
})
