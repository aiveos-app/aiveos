import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { summarizeMemo, type MemoItem } from '@aiveos/protocol'
import { api } from './api'
import { memoDatabaseName } from './memoVaultDb'
import { trackMemoSave } from './memoDrafts'
import { memoRequestInit } from './memoSession'
import { runLogoutCleanups, setWorkbenchNamespace } from './runtime'
import { ApiError } from './apiClient/http'
import { importMemosFromFile } from './memoBackupIO'
import { coalesceOutboxOp, isNetworkLikeError, type MemoOutboxOp } from './memoOutbox'
import { filterMemoSummaries } from './memoStoreHelpers'
import { clearMemoStore, extractMemoConflict, formatMemoError, useMemoStore } from './memos'
import { extractCardPreview } from '../components/memos/memoUiUtils'

const SAMPLE_MEMO: MemoItem = {
  id: 'memo_1',
  target: { type: 'session', runnerId: 'local', sessionId: 'sess-1' },
  targetKey: 'session:local:sess-1',
  targetSnapshot: { sessionTitle: 'Debug Login' },
  content: '# Auth checklist\n- [ ] Check cookie\n- [x] Verify JWT\nExtra note #auth',
  tags: ['auth'],
  pinned: false,
  version: 1,
  syncSeq: 1,
  createdAt: 1000,
  updatedAt: 2000,
}

describe('useMemoStore (mandatory vault + delta sync + offline outbox)', () => {
  beforeEach(() => {
    clearMemoStore()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loads index, runs delta sync, serves 0-request cached loadMemo, and updates counts across CRUD', async () => {
    vi.spyOn(api, 'memoIndex').mockResolvedValue({
      byTargetKey: {},
      total: 0,
      trashed: 0,
      latestSeq: 0,
      vault: { state: 'unlocked', initialized: true, locked: false, hasRecoveryKey: true, vaultEpoch: 'ep1' },
    })
    vi.spyOn(api, 'createMemo').mockResolvedValue({ memo: SAMPLE_MEMO })
    vi.spyOn(api, 'updateMemo').mockImplementation(async (_id, patch) => ({
      memo: {
        ...SAMPLE_MEMO,
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        version: SAMPLE_MEMO.version + 1,
        syncSeq: 2,
        updatedAt: 3000,
      },
    }))
    vi.spyOn(api, 'deleteMemo').mockResolvedValue({ ok: true })
    const getMemoSpy = vi.spyOn(api, 'memo')

    await useMemoStore.getState().loadIndex()
    expect(useMemoStore.getState().indexLoaded).toBe(true)
    expect(useMemoStore.getState().vault.state).toBe('unlocked')

    const created = await useMemoStore.getState().createMemo({
      target: SAMPLE_MEMO.target,
      content: SAMPLE_MEMO.content,
    })
    expect(created.id).toBe('memo_1')
    expect(useMemoStore.getState().total).toBe(1)
    expect(useMemoStore.getState().byTargetKey['session:local:sess-1']).toEqual({ total: 1 })

    // Reopening an unchanged memo hits memory LRU with 0 HTTP requests
    const loaded = await useMemoStore.getState().loadMemo('memo_1')
    expect(loaded.id).toBe('memo_1')
    expect(getMemoSpy).not.toHaveBeenCalled()

    const toggled = await useMemoStore.getState().toggleTaskLine(created, 0)
    expect(toggled.content).toContain('- [x] Check cookie')

    await useMemoStore.getState().updateMemo('memo_1', { pinned: true })
    expect(useMemoStore.getState().summaries.memo_1.pinned).toBe(true)

    await useMemoStore.getState().deleteMemo('memo_1')
    expect(useMemoStore.getState().total).toBe(0)
    expect(useMemoStore.getState().trashed).toBe(1)
  })

  it('orders previously completed notes by pin and update time like any other memo', () => {
    const old = summarizeMemo(SAMPLE_MEMO)
    const recent = { ...old, id: 'recent', done: true, updatedAt: old.updatedAt + 1 }
    const pinned = { ...old, id: 'pinned', pinned: true }
    expect(filterMemoSummaries({ old, recent, pinned }, {}).map((m) => m.id)).toEqual(['pinned', 'recent', old.id])
  })

  it('queues offline creates/edits optimistically and flushes them when network returns', async () => {
    vi.spyOn(api, 'memoIndex').mockResolvedValue({
      byTargetKey: {},
      total: 0,
      trashed: 0,
      latestSeq: 0,
      vault: { state: 'unlocked', initialized: true, locked: false, hasRecoveryKey: true, vaultEpoch: 'ep1' },
    })
    await useMemoStore.getState().loadIndex()

    const createSpy = vi
      .spyOn(api, 'createMemo')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ memo: SAMPLE_MEMO })

    const local = await useMemoStore.getState().createMemo({
      target: SAMPLE_MEMO.target,
      content: 'Offline draft',
    })
    expect(local.id).toMatch(/^local_memo_/)
    expect(useMemoStore.getState().syncState).toBe('offline')
    expect(useMemoStore.getState().pendingOpsCount).toBe(1)

    // Subsequent edit while still offline merges into the pending create
    await useMemoStore.getState().updateMemo(local.id, { content: SAMPLE_MEMO.content })
    expect(useMemoStore.getState().pendingOpsCount).toBe(1)

    // Flush once online swaps temporary ID to server ID
    await useMemoStore.getState().flushOutbox()
    expect(createSpy).toHaveBeenCalledTimes(2)
    expect(useMemoStore.getState().pendingOpsCount).toBe(0)
    expect(useMemoStore.getState().resolveMemoId(local.id)).toBe('memo_1')
    expect(useMemoStore.getState().summaries.memo_1?.title).toBe('Auth checklist')
  })

  it('does not count a discarded unsynced draft as recoverable trash', async () => {
    vi.spyOn(api, 'createMemo').mockRejectedValue(new TypeError('Failed to fetch'))
    const local = await useMemoStore.getState().createMemo({ target: SAMPLE_MEMO.target, content: 'Draft' })
    await useMemoStore.getState().deleteMemo(local.id)
    expect(useMemoStore.getState()).toMatchObject({ total: 0, trashed: 0, pendingOpsCount: 0 })
  })

  it('coalesces sequential outbox operations cleanly', () => {
    let ops: MemoOutboxOp[] = []
    ops = coalesceOutboxOp(ops, {
      opId: '1',
      kind: 'update',
      memoId: 'm1',
      patch: { content: 'a', expectedVersion: 2 },
      updatedAt: 100,
    })
    ops = coalesceOutboxOp(ops, {
      opId: '2',
      kind: 'update',
      memoId: 'm1',
      patch: { content: 'ab', pinned: true, expectedVersion: 3 },
      updatedAt: 200,
    })
    expect(ops).toHaveLength(1)
    expect(ops[0].kind === 'update' && ops[0].patch).toMatchObject({ content: 'ab', pinned: true, expectedVersion: 2 })

    // Deleting a local unsynced create cancels it completely
    let localOps: MemoOutboxOp[] = [
      {
        opId: 'c1',
        kind: 'create',
        localId: 'local_memo_x',
        body: { target: { type: 'global' }, content: '' },
        createdAt: 1,
      },
    ]
    localOps = coalesceOutboxOp(localOps, { opId: 'd1', kind: 'delete', memoId: 'local_memo_x', createdAt: 2 })
    expect(localOps).toHaveLength(0)
  })

  it('clears all summaries and cache when locking the vault', async () => {
    vi.spyOn(api, 'lockMemoVault').mockResolvedValue({
      status: { state: 'locked', initialized: true, locked: true, hasRecoveryKey: true, trashedCount: 0 },
    })
    useMemoStore.getState().rememberMemos([SAMPLE_MEMO])
    expect(filterMemoSummaries(useMemoStore.getState().summaries, { q: 'auth' })).toHaveLength(1)

    await useMemoStore.getState().lockVault()
    expect(useMemoStore.getState().vault.locked).toBe(true)
    expect(useMemoStore.getState().summaries).toEqual({})
    expect(useMemoStore.getState().cache).toEqual({})
  })

  it('does not turn a confirmed conflict into a queued offline edit when connectivity drops', () => {
    vi.stubGlobal('navigator', { onLine: false })
    try {
      expect(isNetworkLikeError(new ApiError('conflict', 409, 'memo_version_conflict'))).toBe(false)
      expect(isNetworkLikeError(new TypeError('Failed to fetch'))).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('extracts 409 conflicts, summarizes memos, and formats errors cleanly', () => {
    const conflictErr = new ApiError('memo_version_conflict', 409, 'memo_version_conflict', { memo: SAMPLE_MEMO })
    expect(extractMemoConflict(conflictErr)?.id).toBe('memo_1')
    expect(formatMemoError(new ApiError('invalid_passphrase', 403, 'invalid_passphrase'))).toContain('口令不正确')
    expect(formatMemoError(new ApiError('memo_vault_uninitialized', 423, 'memo_vault_uninitialized'))).toContain(
      '强制加密',
    )
    expect(formatMemoError(new ApiError('passphrase_common_weak', 400, 'passphrase_common_weak'))).toContain('常见')
    expect(formatMemoError(new ApiError('passphrase_needs_variety', 400, 'passphrase_needs_variety'))).toContain('2 类')

    const summary = summarizeMemo(SAMPLE_MEMO)
    expect(summary.title).toBe('Auth checklist')
    expect(summary.checklist).toEqual({ total: 2, checked: 1 })
    expect(extractCardPreview(SAMPLE_MEMO.content).snippet).toBe('Check cookie · Verify JWT')
  })

  it('streams and chunks large .jsonl and .json backups with progress reporting', async () => {
    const header = JSON.stringify({ format: 'aiveos-memos-jsonl-v1', exportedAt: 1000, count: 230 })
    const rows = Array.from({ length: 230 }, (_, i) =>
      JSON.stringify({ target: { type: 'global' }, title: `Note ${i}`, content: `Body ${i}` }),
    )
    const jsonlFile = new File([[header, ...rows].join('\n')], 'backup.jsonl', { type: 'application/x-ndjson' })
    const batchSizes: number[] = []
    const percents: number[] = []

    const res = await importMemosFromFile(
      jsonlFile,
      async (batch) => {
        batchSizes.push(batch.length)
        return { imported: batch.length, skipped: 0 }
      },
      (p) => percents.push(p.percent),
    )

    expect(res).toEqual({ imported: 230, skipped: 0 })
    expect(batchSizes).toEqual([100, 100, 30])
    expect(percents[percents.length - 1]).toBe(100)

    const jsonFile = new File(
      [JSON.stringify({ format: 'aiveos-memos-v1', memos: [{ target: { type: 'global' }, content: 'Legacy' }] })],
      'legacy.json',
      { type: 'application/json' },
    )
    const legacyRes = await importMemosFromFile(jsonFile, async (batch) => ({ imported: batch.length, skipped: 0 }))
    expect(legacyRes).toEqual({ imported: 1, skipped: 0 })
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('memo login and account boundaries', () => {
  const index = {
    byTargetKey: {},
    total: 0,
    trashed: 0,
    latestSeq: 0,
    vault: { state: 'unlocked' as const, initialized: true, locked: false, hasRecoveryKey: true, vaultEpoch: 'ep1' },
  }
  const state = useMemoStore.getState
  beforeEach(() => {
    clearMemoStore()
    setWorkbenchNamespace('first')
    vi.spyOn(api, 'memoIndex').mockResolvedValue(index)
  })
  afterEach(() => {
    setWorkbenchNamespace('')
    clearMemoStore()
    vi.restoreAllMocks()
  })

  it('reopens a memo on the version saved while switching tabs without blocking other memos', async () => {
    await state().loadIndex()
    const other = { ...SAMPLE_MEMO, id: 'other' }
    state().rememberMemos([SAMPLE_MEMO, other])
    const response = deferred<void>()
    const updated = { ...SAMPLE_MEMO, version: 2, syncSeq: 2, content: 'new' }
    const saving = trackMemoSave(
      SAMPLE_MEMO.id,
      response.promise.then(() => state().rememberMemos([updated])),
    )
    const reopening = state().loadMemo(SAMPLE_MEMO.id)
    expect(await state().loadMemo(other.id)).toEqual(other)
    response.resolve()
    await saving
    expect(await reopening).toEqual(updated)
  })

  it('clears plaintext, isolates database names and rejects a delayed read when accounts change', async () => {
    expect(memoDatabaseName('one')).not.toBe(memoDatabaseName('two'))
    const init = memoRequestInit()
    expect(new Headers(init.headers).get('x-aiveos-memo-scope')).toBe('first')
    await state().loadIndex()
    const response = deferred<{ memo: MemoItem }>()
    const get = vi.spyOn(api, 'memo').mockReturnValue(response.promise)
    const loading = state().loadMemo(SAMPLE_MEMO.id)
    await vi.waitFor(() => expect(get).toHaveBeenCalled())
    setWorkbenchNamespace('second')
    expect(init.signal?.aborted).toBe(true)
    response.resolve({ memo: SAMPLE_MEMO })
    await expect(loading).rejects.toMatchObject({ name: 'AbortError' })
    expect(state().summaries).toEqual({})
    expect(state().cache).toEqual({})
    expect(state().vault.locked).toBe(true)
  })

  it('discards delayed index and sync responses across logout and re-login', async () => {
    const delayed = deferred<typeof index>()
    vi.mocked(api.memoIndex).mockReturnValueOnce(delayed.promise)
    const loading = state().loadIndex()
    runLogoutCleanups()
    delayed.resolve(index)
    await loading
    expect(state().indexLoaded).toBe(false)
    await state().loadIndex()
    const delta = deferred<Awaited<ReturnType<typeof api.syncMemos>>>()
    vi.spyOn(api, 'syncMemos').mockReturnValue(delta.promise)
    const syncing = state().syncDelta()
    runLogoutCleanups()
    await state().loadIndex()
    delta.resolve({
      vaultEpoch: 'ep1',
      upserts: [summarizeMemo(SAMPLE_MEMO)],
      deletedIds: [],
      latestSeq: 1,
      hasMore: false,
    })
    await syncing
    expect(state().summaries).toEqual({})
    expect(state().latestSeq).toBe(0)
  })

  it('keeps delayed outbox responses out of a subsequent login even with the same namespace', async () => {
    await state().loadIndex()
    const saved = deferred<{ memo: MemoItem }>()
    vi.spyOn(api, 'createMemo').mockRejectedValueOnce(new TypeError('offline')).mockReturnValueOnce(saved.promise)
    await state().createMemo({ target: SAMPLE_MEMO.target, content: 'queued' })
    const flushing = state().flushOutbox()
    runLogoutCleanups()
    await state().loadIndex()
    saved.resolve({ memo: SAMPLE_MEMO })
    await flushing
    expect(state().total).toBe(0)
    expect(state().idAliases).toEqual({})
    expect(state().pendingOpsCount).toBe(0)
  })

  it('advances only a contiguous sync cursor when local changes follow remote changes', async () => {
    await state().loadIndex()
    const local = { ...SAMPLE_MEMO, id: 'local', syncSeq: 2 }
    vi.spyOn(api, 'createMemo').mockResolvedValue({ memo: local })
    await state().createMemo({ target: local.target, content: local.content })
    expect(state().latestSeq).toBe(0)
    const sync = vi.spyOn(api, 'syncMemos').mockResolvedValue({
      vaultEpoch: 'ep1',
      latestSeq: 2,
      upserts: [summarizeMemo(SAMPLE_MEMO), summarizeMemo(local)],
      deletedIds: [],
      hasMore: false,
    })
    await state().syncDelta()
    expect(sync.mock.calls[0][0]).toBe(0)
    expect(state().total).toBe(2)
    expect(state().latestSeq).toBe(2)
    vi.spyOn(api, 'memo').mockResolvedValue({ memo: { ...SAMPLE_MEMO, syncSeq: 6, version: 3 } })
    await state().loadMemo(SAMPLE_MEMO.id)
    expect(state().latestSeq).toBe(2)
  })
})
