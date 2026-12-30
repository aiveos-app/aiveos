import type {
  CascadeMemosQuery,
  ChangeMemoPassphraseRequest,
  CreateMemoRequest,
  ImportMemosRequest,
  ListMemosQuery,
  MemoIndexResponse,
  MemoVaultStatus,
  RecoverMemoVaultRequest,
  SetupMemoVaultRequest,
  UnlockMemoVaultRequest,
  UpdateMemoRequest,
} from '@aiveos/protocol'
import { applyMemoPolicy, authorizeMemo, sealedApi, withMemoPassphrase } from '../memoProtection'
import { inMemoSession, memoRequestInit, memoSessionSignal } from '../memoSession'
import type { RunnerRequestFn } from './http'

export function createMemosApi(send: RunnerRequestFn) {
  const request: RunnerRequestFn = <T>(path: string, init?: RequestInit) =>
    inMemoSession(send<T>(path, memoRequestInit(init), { hub: true }))
  async function memoIndex(signal?: AbortSignal): Promise<MemoIndexResponse> {
    const session = memoSessionSignal()
    const index = await request<MemoIndexResponse>('/api/memos/index', { signal })
    session.throwIfAborted()
    return applyMemoPolicy(index)
  }

  return {
    memoIndex,
    async memoVault(signal?: AbortSignal) {
      const { vault, trashed } = await memoIndex(signal)
      return { status: { ...vault, trashedCount: trashed } }
    },
    syncMemos: async (sinceSeq = 0, limit = 500, signal?: AbortSignal) =>
      inMemoSession(sealedApi().syncMemos(sinceSeq, limit, signal)),
    memos: async (query: ListMemosQuery = {}, signal?: AbortSignal) => inMemoSession(sealedApi().memos(query, signal)),
    memoSummaries: async (query: ListMemosQuery = {}, signal?: AbortSignal) =>
      inMemoSession(sealedApi().memoSummaries(query, signal)),
    cascadeMemos: async (query: CascadeMemosQuery, signal?: AbortSignal) =>
      inMemoSession(sealedApi().cascadeMemos(query, signal)),
    memo: async (id: string, signal?: AbortSignal) => inMemoSession(sealedApi().memo(id, signal)),
    createMemo: async (body: CreateMemoRequest) => inMemoSession(sealedApi().createMemo(body)),
    updateMemo: async (id: string, body: UpdateMemoRequest) => inMemoSession(sealedApi().updateMemo(id, body)),
    deleteMemo: async (id: string, permanent = false) => inMemoSession(sealedApi().deleteMemo(id, permanent)),
    restoreMemo: async (id: string) => inMemoSession(sealedApi().restoreMemo(id)),
    emptyMemoTrash: async () => inMemoSession(sealedApi().emptyMemoTrash()),
    exportMemos: (passphrase: string) =>
      withMemoPassphrase(passphrase, (backup) => inMemoSession(backup.exportMemos())),
    importMemos: (body: ImportMemosRequest, passphrase: string) =>
      withMemoPassphrase(passphrase, (backup) => inMemoSession(backup.importMemos(body))),
    enableMemoVault: async (body: SetupMemoVaultRequest) => authorizeMemo(request, 'setup', '', body.passphrase),
    unlockMemoVault: async (body: UnlockMemoVaultRequest): Promise<{ status: MemoVaultStatus }> =>
      authorizeMemo(request, 'unlock', body.passphrase),
    lockMemoVault: async () => {
      return request<{ status: MemoVaultStatus }>('/api/memos/vault/lock', { method: 'POST' })
    },
    changeMemoPassphrase: async (body: ChangeMemoPassphraseRequest) =>
      authorizeMemo(request, 'change', body.currentPassphrase, body.newPassphrase),
    recoverMemoVault: async (body: RecoverMemoVaultRequest) =>
      authorizeMemo(request, 'recover', body.recoveryKey, body.newPassphrase),
  }
}
