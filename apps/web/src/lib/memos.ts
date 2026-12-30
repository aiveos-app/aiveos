import {
  memoTargetKey,
  summarizeMemo,
  toggleMarkdownTaskLine,
  type CreateMemoRequest,
  type ImportMemosRequest,
  type ImportMemosResponse,
  type MemoExportBundle,
  type MemoIndexEntry,
  type MemoItem,
  type MemoSummary,
  type MemoTarget,
  type MemoTargetSnapshot,
  type MemoVaultPolicy,
  type MemoVaultState,
  type MemoVaultStatus,
  type SetupMemoVaultResponse,
  type UpdateMemoRequest,
} from '@aiveos/protocol'
import { create } from 'zustand'
import { api } from './api'
import { clearAllMemoDirtyStates, pendingMemoSave } from './memoDrafts'
import { clearMemoSecrets } from './memoProtection'
import { isLocalMemoId } from './memoOutbox'
import {
  extractMemoConflict,
  formatMemoError,
  isMemoVaultLockedError,
  isMemoVaultUninitializedError,
  recomputeMemoIndex,
} from './memoStoreHelpers'
import {
  resetSyncRuntime,
  runCreateMemo,
  runDeleteMemo,
  runFlushOutbox,
  runLoadIndex,
  runSyncDelta,
  runUpdateMemo,
  type SyncStoreBridge,
} from './memoSyncRunner'
import { memoVaultDb, wipeMemoVaultDb } from './memoVaultDb'
import { inMemoSession, memoSessionSignal, onMemoAccessLost } from './memoSession'
import { registerLogoutCleanup, subscribeWorkbenchNamespace } from './runtime'

export { extractMemoConflict, formatMemoError, isMemoVaultLockedError, isMemoVaultUninitializedError }

export type MemoSheetRequest =
  | {
      mode: 'target'
      target: MemoTarget
      targetSnapshot?: MemoTargetSnapshot
      cascade?: { runnerId: string; projectPath?: string; sessionId?: string }
    }
  | { mode: 'memo'; memoId: string; initialMemo?: MemoItem }
  | {
      mode: 'create'
      target: MemoTarget
      targetSnapshot?: MemoTargetSnapshot
      initialTitle?: string
      initialContent?: string
    }
  | { mode: 'all' }

export type MemoSecurityTab = 'vault' | 'trash' | 'backup'
export type MemoSyncState = 'idle' | 'syncing' | 'offline' | 'error'
export interface PendingRecoveryKey {
  key: string
  reason: 'setup' | 'recover' | 'change'
}

export interface MemoVaultSummary extends MemoVaultPolicy {
  state: MemoVaultState
  initialized: boolean
  locked: boolean
  hasRecoveryKey: boolean
  vaultEpoch?: string
}

const DEFAULT_VAULT: MemoVaultSummary = {
  state: 'uninitialized',
  initialized: false,
  locked: true,
  hasRecoveryKey: false,
}

interface MemoStoreState {
  summaries: Record<string, MemoSummary>
  byTargetKey: Record<string, MemoIndexEntry>
  total: number
  trashed: number
  latestSeq: number
  vault: MemoVaultSummary
  indexLoaded: boolean
  indexLoading: boolean
  syncState: MemoSyncState
  pendingOpsCount: number
  encryptedCacheActive: boolean
  revision: number
  cache: Record<string, MemoItem>
  idAliases: Record<string, string>
  sheet: MemoSheetRequest | null
  securitySheetTab: MemoSecurityTab | null
  pendingRecoveryKey: PendingRecoveryKey | null
  error: string | null

  loadIndex: (force?: boolean) => Promise<void>
  syncDelta: () => Promise<void>
  flushOutbox: () => Promise<void>
  loadMemo: (id: string, signal?: AbortSignal) => Promise<MemoItem>
  resolveMemoId: (id: string) => string

  openTargetSheet: (
    target: MemoTarget,
    targetSnapshot?: MemoTargetSnapshot,
    cascade?: { runnerId: string; projectPath?: string; sessionId?: string },
  ) => void
  openMemoSheet: (memoId: string, initialMemo?: MemoItem) => void
  openCreateSheet: (opts: {
    target: MemoTarget
    targetSnapshot?: MemoTargetSnapshot
    initialTitle?: string
    initialContent?: string
  }) => void
  openAllSheet: () => void
  closeSheet: () => void
  openSecuritySheet: (tab?: MemoSecurityTab) => void
  closeSecuritySheet: () => void
  dismissRecoveryKey: () => void

  markVaultLocked: (state?: 'uninitialized' | 'locked') => void
  enableVault: (passphrase: string) => Promise<SetupMemoVaultResponse>
  unlockVault: (passphrase: string) => Promise<MemoVaultStatus>
  lockVault: () => Promise<MemoVaultStatus>
  changePassphrase: (currentPassphrase: string, newPassphrase: string) => Promise<SetupMemoVaultResponse>
  recoverVault: (recoveryKey: string, newPassphrase: string) => Promise<SetupMemoVaultResponse>

  createMemo: (body: CreateMemoRequest) => Promise<MemoItem>
  updateMemo: (id: string, body: UpdateMemoRequest) => Promise<MemoItem>
  deleteMemo: (id: string, permanent?: boolean) => Promise<void>
  restoreMemo: (id: string) => Promise<MemoItem>
  emptyTrash: () => Promise<number>
  exportMemos: (passphrase: string) => Promise<MemoExportBundle>
  importMemos: (body: ImportMemosRequest, passphrase: string) => Promise<ImportMemosResponse>
  toggleTaskLine: (memo: MemoItem, taskIndex: number) => Promise<MemoItem>
  rememberMemos: (items: MemoItem[]) => void
  clearError: () => void
}

const MAX_CACHE_ENTRIES = 200

function trimCache(cache: Record<string, MemoItem>): Record<string, MemoItem> {
  const keys = Object.keys(cache)
  if (keys.length <= MAX_CACHE_ENTRIES) return cache
  const sorted = keys.sort((a, b) => (cache[b]?.updatedAt ?? 0) - (cache[a]?.updatedAt ?? 0))
  const next: Record<string, MemoItem> = {}
  for (const key of sorted.slice(0, MAX_CACHE_ENTRIES)) next[key] = cache[key]
  return next
}

function toVaultSummary(status: MemoVaultStatus): MemoVaultSummary {
  return {
    encryption: status.encryption,
    blocked: status.blocked,
    httpCompat: status.httpCompat,
    state: status.state,
    initialized: status.initialized,
    locked: status.locked,
    hasRecoveryKey: status.hasRecoveryKey,
    vaultEpoch: status.vaultEpoch,
  }
}

export const useMemoStore = create<MemoStoreState>((set, get) => {
  const bridge: SyncStoreBridge = {
    getState: get,
    patchState: (updater) => set((s) => updater(s) as Partial<MemoStoreState>),
    trimCache,
  }

  return {
    summaries: {},
    byTargetKey: {},
    total: 0,
    trashed: 0,
    latestSeq: 0,
    vault: DEFAULT_VAULT,
    indexLoaded: false,
    indexLoading: false,
    syncState: 'idle',
    pendingOpsCount: 0,
    encryptedCacheActive: false,
    revision: 0,
    cache: {},
    idAliases: {},
    sheet: null,
    securitySheetTab: null,
    pendingRecoveryKey: null,
    error: null,

    resolveMemoId: (id) => get().idAliases[id] ?? id,
    loadIndex: (force = false) => runLoadIndex(bridge, force, get().indexLoaded),
    syncDelta: () => runSyncDelta(bridge),
    flushOutbox: () => runFlushOutbox(bridge),

    async loadMemo(rawId, signal) {
      const session = memoSessionSignal()
      if (get().vault.locked) throw new Error('memo_vault_locked')
      const id = get().resolveMemoId(rawId)
      const saving = pendingMemoSave(id)
      if (saving) {
        await inMemoSession(saving, session)
        signal?.throwIfAborted()
      }
      const cached = get().cache[id]
      const summary = get().summaries[id]
      if (cached && (isLocalMemoId(id) || !summary || cached.version >= summary.version)) return cached
      const dbBody = await inMemoSession(memoVaultDb.getBody(id), session)
      signal?.throwIfAborted()
      if (dbBody && (!summary || dbBody.version >= summary.version)) {
        set((s) => ({ cache: trimCache({ ...s.cache, [id]: dbBody }) }))
        return dbBody
      }
      try {
        const { memo } = await inMemoSession(api.memo(id, signal), session)
        signal?.throwIfAborted()
        const nextSummary = summarizeMemo(memo)
        set((s) => {
          const summaries = { ...s.summaries, [memo.id]: nextSummary }
          return {
            summaries,
            cache: trimCache({ ...s.cache, [memo.id]: memo }),
            ...recomputeMemoIndex(summaries),
          }
        })
        void memoVaultDb.putBody(memo)
        return memo
      } catch (err) {
        session.throwIfAborted()
        if (isMemoVaultLockedError(err)) {
          get().markVaultLocked(isMemoVaultUninitializedError(err) ? 'uninitialized' : 'locked')
        }
        throw err
      }
    },

    openTargetSheet: (target, targetSnapshot, cascade) =>
      set({ sheet: { mode: 'target', target, targetSnapshot, cascade }, error: null }),
    openMemoSheet: (memoId, initialMemo) =>
      set((s) => ({
        sheet: { mode: 'memo', memoId, initialMemo },
        cache: initialMemo ? trimCache({ ...s.cache, [memoId]: initialMemo }) : s.cache,
        error: null,
      })),
    openCreateSheet: ({ target, targetSnapshot, initialTitle, initialContent }) =>
      set({ sheet: { mode: 'create', target, targetSnapshot, initialTitle, initialContent }, error: null }),
    openAllSheet: () => set({ sheet: { mode: 'all' }, error: null }),
    closeSheet: () => set({ sheet: null }),
    openSecuritySheet: (tab = 'vault') => set({ securitySheetTab: tab, error: null }),
    closeSecuritySheet: () => set({ securitySheetTab: null }),
    dismissRecoveryKey: () => set({ pendingRecoveryKey: null }),

    markVaultLocked: (state = 'locked') => {
      resetSyncRuntime()
      clearMemoSecrets()
      clearAllMemoDirtyStates()
      void wipeMemoVaultDb()
      set((s) => ({
        vault: {
          encryption: s.vault.encryption,
          blocked: s.vault.blocked,
          httpCompat: s.vault.httpCompat,
          state,
          initialized: state !== 'uninitialized',
          locked: true,
          hasRecoveryKey: state !== 'uninitialized' ? s.vault.hasRecoveryKey : false,
        },
        summaries: {},
        byTargetKey: {},
        total: 0,
        trashed: 0,
        latestSeq: 0,
        cache: {},
        idAliases: {},
        pendingOpsCount: 0,
        encryptedCacheActive: false,
        syncState: 'idle',
        pendingRecoveryKey: null,
        indexLoading: false,
        indexLoaded: true,
        sheet: s.vault.locked ? s.sheet : null,
        revision: s.revision + 1,
      }))
    },

    async enableVault(passphrase) {
      const res = await inMemoSession(api.enableMemoVault({ passphrase }))
      resetSyncRuntime()
      set((s) => ({
        vault: toVaultSummary(res.status),
        trashed: res.status.trashedCount,
        pendingRecoveryKey: { key: res.recoveryKey, reason: 'setup' },
        revision: s.revision + 1,
      }))
      await get().loadIndex(true)
      return res
    },

    async unlockVault(passphrase) {
      const { status } = await inMemoSession(api.unlockMemoVault({ passphrase }))
      resetSyncRuntime()
      set((s) => ({ vault: toVaultSummary(status), trashed: status.trashedCount, revision: s.revision + 1 }))
      await get().loadIndex(true)
      return status
    },

    async lockVault() {
      get().markVaultLocked()
      return (await inMemoSession(api.lockMemoVault())).status
    },

    async changePassphrase(currentPassphrase, newPassphrase) {
      const res = await inMemoSession(api.changeMemoPassphrase({ currentPassphrase, newPassphrase }))
      resetSyncRuntime()
      set((s) => ({
        vault: toVaultSummary(res.status),
        trashed: res.status.trashedCount,
        pendingRecoveryKey: { key: res.recoveryKey, reason: 'change' },
        revision: s.revision + 1,
      }))
      await get().loadIndex(true)
      return res
    },

    async recoverVault(recoveryKey, newPassphrase) {
      const res = await inMemoSession(api.recoverMemoVault({ recoveryKey, newPassphrase }))
      resetSyncRuntime()
      set((s) => ({
        vault: toVaultSummary(res.status),
        trashed: res.status.trashedCount,
        pendingRecoveryKey: { key: res.recoveryKey, reason: 'recover' },
        revision: s.revision + 1,
      }))
      await get().loadIndex(true)
      return res
    },

    createMemo: (body) => {
      set({ error: null })
      return runCreateMemo(bridge, body)
    },
    updateMemo: (id, body) => {
      set({ error: null })
      return runUpdateMemo(bridge, id, body)
    },
    deleteMemo: (id, permanent = false) => {
      set({ error: null })
      return runDeleteMemo(bridge, id, permanent)
    },

    async restoreMemo(id) {
      set({ error: null })
      const { memo } = await inMemoSession(api.restoreMemo(id))
      const summary = summarizeMemo(memo)
      set((s) => {
        const summaries = { ...s.summaries, [memo.id]: summary }
        return {
          summaries,
          ...recomputeMemoIndex(summaries),
          trashed: Math.max(0, s.trashed - 1),
          cache: trimCache({ ...s.cache, [memo.id]: memo }),
          revision: s.revision + 1,
        }
      })
      void memoVaultDb.putBody(memo)
      void memoVaultDb.applySummaryDelta(get().latestSeq, [summary], [])
      return memo
    },

    async emptyTrash() {
      set({ error: null })
      const { deleted } = await inMemoSession(api.emptyMemoTrash())
      set((s) => ({ trashed: 0, revision: s.revision + 1 }))
      return deleted
    },

    exportMemos: (passphrase) => api.exportMemos(passphrase),

    async importMemos(body, passphrase) {
      const res = await inMemoSession(api.importMemos(body, passphrase))
      set((s) => ({ revision: s.revision + 1 }))
      await runSyncDelta(bridge)
      return res
    },

    async toggleTaskLine(memo, taskIndex) {
      const nextContent = toggleMarkdownTaskLine(memo.content, taskIndex)
      if (nextContent === memo.content) return memo
      return get().updateMemo(memo.id, { content: nextContent })
    },

    rememberMemos: (items) => {
      if (!items.length) return
      set((s) => {
        const cache = { ...s.cache }
        const summaries = { ...s.summaries }
        for (const item of items) {
          cache[item.id] = item
          summaries[item.id] = summarizeMemo(item)
        }
        return { cache: trimCache(cache), summaries }
      })
    },

    clearError: () => set({ error: null }),
  }
})

const EMPTY_COUNT: MemoIndexEntry = { total: 0 }

export function useMemoTargetCount(target: MemoTarget | string | null | undefined): MemoIndexEntry {
  const key = typeof target === 'string' ? target : target ? memoTargetKey(target) : ''
  return useMemoStore((s) => (key ? (s.byTargetKey[key] ?? EMPTY_COUNT) : EMPTY_COUNT))
}

export function clearMemoStore() {
  clearMemoSecrets(true)
  resetSyncRuntime()
  clearAllMemoDirtyStates()
  void wipeMemoVaultDb()
  useMemoStore.setState({
    summaries: {},
    byTargetKey: {},
    total: 0,
    trashed: 0,
    latestSeq: 0,
    vault: DEFAULT_VAULT,
    indexLoaded: false,
    indexLoading: false,
    syncState: 'idle',
    pendingOpsCount: 0,
    encryptedCacheActive: false,
    revision: 0,
    cache: {},
    idAliases: {},
    sheet: null,
    securitySheetTab: null,
    pendingRecoveryKey: null,
    error: null,
  })
}

onMemoAccessLost((state) => useMemoStore.getState().markVaultLocked(state))
subscribeWorkbenchNamespace(clearMemoStore)
registerLogoutCleanup(clearMemoStore)
