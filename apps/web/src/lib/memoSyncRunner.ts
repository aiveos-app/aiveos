import {
  summarizeMemo,
  type CreateMemoRequest,
  type MemoItem,
  type MemoSummary,
  type MemoVaultState,
  type UpdateMemoRequest,
} from '@aiveos/protocol'
import { api } from './api'
import { coalesceOutboxOp, createLocalMemoId, isLocalMemoId, isNetworkLikeError, type MemoOutboxOp } from './memoOutbox'
import {
  applyOptimisticMemoPatch,
  buildOptimisticMemo,
  isMemoVaultLockedError,
  isMemoVaultUninitializedError,
  recomputeMemoIndex,
} from './memoStoreHelpers'
import { invalidateMemoSession, memoSessionSignal } from './memoSession'
import { memoVaultDb } from './memoVaultDb'

const RETRY_DELAYS_MS = [1000, 2000, 5000, 15_000]

export interface SyncStoreSnapshot {
  summaries: Record<string, MemoSummary>
  cache: Record<string, MemoItem>
  latestSeq: number
  idAliases: Record<string, string>
  revision: number
  vault: { state: MemoVaultState; initialized: boolean; locked: boolean; hasRecoveryKey: boolean; vaultEpoch?: string }
  resolveMemoId: (id: string) => string
  loadIndex: (force?: boolean) => Promise<void>
  markVaultLocked: (state?: 'uninitialized' | 'locked') => void
}

export interface SyncStoreBridge {
  getState: () => SyncStoreSnapshot
  patchState: (updater: (s: SyncStoreSnapshot) => Record<string, unknown>) => void
  trimCache: (cache: Record<string, MemoItem>) => Record<string, MemoItem>
}

let inflightIndex: Promise<void> | null = null
let inflightSync: Promise<void> | null = null
let inflightFlush: Promise<void> | null = null
let outboxOps: MemoOutboxOp[] = []
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retryAttempt = 0
let lifecycleListenersBound = false

export function resetSyncRuntime(): void {
  invalidateMemoSession()
  inflightIndex = null
  inflightSync = null
  inflightFlush = null
  outboxOps = []
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  retryAttempt = 0
}

function scheduleRetry(bridge: SyncStoreBridge): void {
  if (retryTimer || outboxOps.length === 0) return
  const delay = RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)]
  retryAttempt += 1
  retryTimer = setTimeout(() => {
    retryTimer = null
    void runFlushOutbox(bridge)
  }, delay)
}

function clearRetry(): void {
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  retryAttempt = 0
}

function queueOp(op: MemoOutboxOp, bridge: SyncStoreBridge): number {
  outboxOps = coalesceOutboxOp(outboxOps, op)
  void memoVaultDb.replaceOutbox(outboxOps)
  scheduleRetry(bridge)
  return outboxOps.length
}

function commitMemo(bridge: SyncStoreBridge, memo: MemoItem, replaceId?: string, pendingCount?: number): void {
  const summary = summarizeMemo(memo)
  bridge.patchState((s) => {
    const summaries = { ...s.summaries }
    const cache = { ...s.cache }
    if (replaceId && replaceId !== memo.id) {
      delete summaries[replaceId]
      delete cache[replaceId]
    }
    summaries[memo.id] = summary
    cache[memo.id] = memo
    return {
      summaries,
      cache: bridge.trimCache(cache),
      ...recomputeMemoIndex(summaries),
      ...(replaceId && replaceId !== memo.id ? { idAliases: { ...s.idAliases, [replaceId]: memo.id } } : {}),
      ...(pendingCount !== undefined ? { pendingOpsCount: pendingCount } : {}),
      revision: s.revision + 1,
    }
  })
  void memoVaultDb.putBody(memo)
  void memoVaultDb.applySummaryDelta(
    bridge.getState().latestSeq,
    [summary],
    replaceId && replaceId !== memo.id ? [replaceId] : [],
  )
}

function handleVaultLockError(bridge: SyncStoreBridge, err: unknown): boolean {
  if (!isMemoVaultLockedError(err)) return false
  bridge.getState().markVaultLocked(isMemoVaultUninitializedError(err) ? 'uninitialized' : 'locked')
  return true
}

export function ensureSyncLifecycleListeners(bridge: SyncStoreBridge): void {
  if (lifecycleListenersBound || typeof window === 'undefined') return
  lifecycleListenersBound = true
  const onWake = () => {
    if (bridge.getState().vault.locked) return
    void bridge.getState().loadIndex(true)
  }
  window.addEventListener('online', onWake)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') onWake()
  })
}

export async function runLoadIndex(bridge: SyncStoreBridge, force: boolean, indexLoaded: boolean): Promise<void> {
  if (!force && indexLoaded) return
  if (inflightIndex) return inflightIndex
  ensureSyncLifecycleListeners(bridge)
  bridge.patchState(() => ({ indexLoading: true }))
  const signal = memoSessionSignal()
  inflightIndex = api
    .memoIndex(signal)
    .then(async (res) => {
      if (signal.aborted) return
      const vault = {
        encryption: res.vault.encryption,
        blocked: res.vault.blocked,
        httpCompat: res.vault.httpCompat,
        state: res.vault.state,
        initialized: res.vault.initialized,
        locked: res.vault.locked,
        hasRecoveryKey: res.vault.hasRecoveryKey,
        vaultEpoch: res.vault.vaultEpoch,
      }
      if (vault.locked) {
        bridge.getState().markVaultLocked(vault.initialized ? 'locked' : 'uninitialized')
        bridge.patchState(() => ({ vault, indexLoaded: true, indexLoading: false }))
        return
      }

      const prevEpoch = bridge.getState().vault.vaultEpoch
      if (prevEpoch && prevEpoch !== vault.vaultEpoch) {
        bridge.getState().markVaultLocked()
        void bridge.getState().loadIndex(true)
        return
      }
      let dbReady = false
      if (res.vault.vaultEpoch && res.vault.cacheKey) {
        dbReady = await memoVaultDb.open(res.vault.vaultEpoch, res.vault.cacheKey)
      } else {
        memoVaultDb.close()
      }

      if (signal.aborted) return
      let { summaries, latestSeq } = bridge.getState()
      if (dbReady && Object.keys(summaries).length === 0) {
        const hydrated = await memoVaultDb.readHydrationState()
        if (signal.aborted) return
        if (hydrated.summaries.length > 0 || hydrated.lastSeq > 0) {
          summaries = Object.fromEntries(hydrated.summaries.map((s) => [s.id, s]))
          latestSeq = hydrated.lastSeq
        }
        if (hydrated.outbox.length > 0 && outboxOps.length === 0) outboxOps = hydrated.outbox
      }

      const computed = Object.keys(summaries).length > 0 ? recomputeMemoIndex(summaries) : null
      bridge.patchState(() => ({
        summaries,
        byTargetKey: computed ? computed.byTargetKey : res.byTargetKey,
        total: computed ? computed.total : res.total,
        open: computed ? computed.open : res.open,
        trashed: res.trashed ?? 0,
        latestSeq,
        vault,
        pendingOpsCount: outboxOps.length,
        encryptedCacheActive: dbReady,
        indexLoaded: true,
        indexLoading: false,
      }))

      if (outboxOps.length > 0) await runFlushOutbox(bridge)
      if (signal.aborted) return
      if (latestSeq < res.latestSeq || (res.total > 0 && Object.keys(summaries).length === 0)) {
        void runSyncDelta(bridge)
      }
    })
    .catch((err) => {
      if (signal.aborted || handleVaultLockError(bridge, err)) return
      bridge.patchState(() => ({
        indexLoading: false,
        syncState: isNetworkLikeError(err) ? 'offline' : 'error',
      }))
    })
    .finally(() => {
      if (!signal.aborted) inflightIndex = null
    })
  return inflightIndex
}

export async function runSyncDelta(bridge: SyncStoreBridge): Promise<void> {
  if (bridge.getState().vault.locked) return
  if (inflightSync) return inflightSync
  bridge.patchState(() => ({ syncState: 'syncing' }))
  const signal = memoSessionSignal()
  inflightSync = (async () => {
    try {
      let cursor = bridge.getState().latestSeq
      const changes = new Map<string, MemoSummary | null>()
      let hasMore = true

      while (hasMore) {
        const res = await api.syncMemos(cursor, 500, signal)
        if (signal.aborted) return
        const currentEpoch = bridge.getState().vault.vaultEpoch
        if (res.vaultEpoch && currentEpoch && res.vaultEpoch !== currentEpoch) {
          void bridge.getState().loadIndex(true)
          return
        }
        for (const item of res.upserts) changes.set(item.id, item)
        for (const id of res.deletedIds) changes.set(id, null)
        if (res.hasMore && res.latestSeq <= cursor) throw new Error('memo_invalid_cursor')
        cursor = Math.max(cursor, res.latestSeq)
        hasMore = res.hasMore
      }

      // Only a contiguous delta can advance the cursor. Preserve edits made during the fetch.
      const summaries = { ...bridge.getState().summaries }
      const cache = { ...bridge.getState().cache }
      const allUpserts: MemoSummary[] = []
      const allDeleted: string[] = []
      const pending = new Set(outboxOps.map((op) => (op.kind === 'create' ? op.localId : op.memoId)))
      for (const [id, item] of changes) {
        if (pending.has(id) || summaries[id]?.syncSeq > (item?.syncSeq ?? cursor)) continue
        if (item) {
          summaries[id] = item
          allUpserts.push(item)
          if (cache[id] && cache[id].version < item.version) delete cache[id]
        } else {
          delete summaries[id]
          delete cache[id]
          allDeleted.push(id)
        }
      }
      bridge.patchState((s) => ({
        summaries,
        cache,
        ...recomputeMemoIndex(summaries),
        latestSeq: cursor,
        syncState: outboxOps.length > 0 ? 'offline' : 'idle',
        revision: allUpserts.length || allDeleted.length ? s.revision + 1 : s.revision,
      }))
      if (allUpserts.length || allDeleted.length || cursor > 0) {
        await memoVaultDb.applySummaryDelta(cursor, allUpserts, allDeleted)
      }
    } catch (err) {
      if (signal.aborted) return
      if (isMemoVaultLockedError(err)) {
        bridge.getState().markVaultLocked(isMemoVaultUninitializedError(err) ? 'uninitialized' : 'locked')
        return
      }
      bridge.patchState(() => ({ syncState: isNetworkLikeError(err) ? 'offline' : 'error' }))
    }
  })().finally(() => {
    if (!signal.aborted) inflightSync = null
  })
  return inflightSync
}

export async function runFlushOutbox(bridge: SyncStoreBridge): Promise<void> {
  if (bridge.getState().vault.locked || outboxOps.length === 0) return
  if (inflightFlush) return inflightFlush
  bridge.patchState(() => ({ syncState: 'syncing' }))
  const signal = memoSessionSignal()
  inflightFlush = (async () => {
    while (outboxOps.length > 0) {
      const op = outboxOps[0]
      try {
        if (op.kind === 'create') {
          const { memo } = await api.createMemo(op.body)
          if (signal.aborted) return
          outboxOps = outboxOps.slice(1)
          commitMemo(bridge, memo, op.localId, outboxOps.length)
        } else if (op.kind === 'update') {
          const { memo } = await api.updateMemo(bridge.getState().resolveMemoId(op.memoId), op.patch)
          if (signal.aborted) return
          outboxOps = outboxOps.slice(1)
          commitMemo(bridge, memo, undefined, outboxOps.length)
        } else if (op.kind === 'delete') {
          await api.deleteMemo(bridge.getState().resolveMemoId(op.memoId), op.permanent)
          if (signal.aborted) return
          outboxOps = outboxOps.slice(1)
          bridge.patchState((s) => ({ pendingOpsCount: outboxOps.length, revision: s.revision + 1 }))
        }
        await memoVaultDb.replaceOutbox(outboxOps)
        if (signal.aborted) return
        retryAttempt = 0
      } catch (err) {
        if (signal.aborted || handleVaultLockError(bridge, err)) return
        if (isNetworkLikeError(err)) {
          bridge.patchState(() => ({ syncState: 'offline', pendingOpsCount: outboxOps.length }))
          scheduleRetry(bridge)
          return
        }
        outboxOps = outboxOps.slice(1)
        await memoVaultDb.replaceOutbox(outboxOps)
        if (signal.aborted) return
        bridge.patchState(() => ({ pendingOpsCount: outboxOps.length, syncState: 'error' }))
        void runSyncDelta(bridge)
      }
    }
    clearRetry()
    bridge.patchState(() => ({ syncState: 'idle', pendingOpsCount: 0 }))
  })().finally(() => {
    if (!signal.aborted) inflightFlush = null
  })
  return inflightFlush
}

export async function runCreateMemo(bridge: SyncStoreBridge, body: CreateMemoRequest): Promise<MemoItem> {
  const signal = memoSessionSignal()
  try {
    const { memo } = await api.createMemo(body)
    signal.throwIfAborted()
    commitMemo(bridge, memo)
    return memo
  } catch (err) {
    signal.throwIfAborted()
    if (handleVaultLockError(bridge, err) || !isNetworkLikeError(err)) throw err
    const localId = createLocalMemoId()
    const optimistic = buildOptimisticMemo(localId, body)
    const summary = summarizeMemo(optimistic)
    const pending = queueOp(
      {
        opId: `op_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'create',
        localId,
        body,
        createdAt: Date.now(),
      },
      bridge,
    )
    bridge.patchState((s) => {
      const summaries = { ...s.summaries, [localId]: summary }
      return {
        summaries,
        ...recomputeMemoIndex(summaries),
        cache: bridge.trimCache({ ...s.cache, [localId]: optimistic }),
        pendingOpsCount: pending,
        syncState: 'offline',
        revision: s.revision + 1,
      }
    })
    void memoVaultDb.putBody(optimistic)
    return optimistic
  }
}

export async function runUpdateMemo(
  bridge: SyncStoreBridge,
  rawId: string,
  body: UpdateMemoRequest,
): Promise<MemoItem> {
  const signal = memoSessionSignal()
  const id = bridge.getState().resolveMemoId(rawId)
  const queueOffline = (): MemoItem | null => {
    const st = bridge.getState()
    const patched = applyOptimisticMemoPatch(st.cache[id], st.summaries[id], body)
    if (!patched) return null
    const pending = queueOp(
      {
        opId: `op_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: 'update',
        memoId: id,
        patch: body,
        updatedAt: Date.now(),
      },
      bridge,
    )
    bridge.patchState((s) => {
      const summaries = { ...s.summaries, [id]: patched.summary }
      return {
        summaries,
        ...recomputeMemoIndex(summaries),
        cache: patched.item ? bridge.trimCache({ ...s.cache, [id]: patched.item }) : s.cache,
        pendingOpsCount: pending,
        syncState: 'offline',
        revision: s.revision + 1,
      }
    })
    if (patched.item) void memoVaultDb.putBody(patched.item)
    return patched.item ?? null
  }

  if (isLocalMemoId(id)) {
    const item = queueOffline()
    if (!item) throw new Error('memo_not_found')
    return item
  }
  try {
    const { memo } = await api.updateMemo(id, body)
    signal.throwIfAborted()
    commitMemo(bridge, memo)
    return memo
  } catch (err) {
    signal.throwIfAborted()
    if (handleVaultLockError(bridge, err) || !isNetworkLikeError(err)) throw err
    const item = queueOffline()
    if (item) return item
    return {
      id,
      target: { type: 'global' },
      targetKey: 'global',
      content: body.content ?? '',
      tags: [],
      pinned: Boolean(body.pinned),
      done: Boolean(body.done),
      version: body.expectedVersion ?? 1,
      syncSeq: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
  }
}

export async function runDeleteMemo(bridge: SyncStoreBridge, rawId: string, permanent = false): Promise<void> {
  const signal = memoSessionSignal()
  const id = bridge.getState().resolveMemoId(rawId)
  const removeLocally = (pendingCount = outboxOps.length) => {
    bridge.patchState((s) => {
      const summaries = { ...s.summaries }
      const existed = Boolean(summaries[id])
      delete summaries[id]
      const cache = { ...s.cache }
      delete cache[id]
      return {
        summaries,
        ...recomputeMemoIndex(summaries),
        trashed: permanent
          ? Math.max(0, (s as unknown as { trashed: number }).trashed - (existed ? 0 : 1))
          : (s as unknown as { trashed: number }).trashed + (existed ? 1 : 0),
        cache,
        pendingOpsCount: pendingCount,
        revision: s.revision + 1,
      }
    })
    void memoVaultDb.applySummaryDelta(bridge.getState().latestSeq, [], [id])
  }

  if (isLocalMemoId(id)) {
    const pending = queueOp(
      { opId: `op_${Date.now()}`, kind: 'delete', memoId: id, permanent, createdAt: Date.now() },
      bridge,
    )
    removeLocally(pending)
    return
  }
  try {
    await api.deleteMemo(id, permanent)
    signal.throwIfAborted()
    removeLocally()
    if (permanent) void bridge.getState().loadIndex(true)
  } catch (err) {
    signal.throwIfAborted()
    if (isMemoVaultLockedError(err)) {
      bridge.getState().markVaultLocked(isMemoVaultUninitializedError(err) ? 'uninitialized' : 'locked')
      throw err
    }
    if (!isNetworkLikeError(err)) throw err
    const pending = queueOp(
      { opId: `op_${Date.now()}`, kind: 'delete', memoId: id, permanent, createdAt: Date.now() },
      bridge,
    )
    removeLocally(pending)
    bridge.patchState(() => ({ syncState: 'offline' }))
  }
}
