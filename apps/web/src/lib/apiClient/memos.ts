import type {
  CascadeMemosQuery,
  CascadeMemosResponse,
  CreateMemoRequest,
  ListMemosQuery,
  ListMemosResponse,
  MemoIndexResponse,
  MemoItem,
  UpdateMemoRequest,
} from '@aiveos/protocol'
import { qs, type RunnerRequestFn } from './http'

export function createMemosApi(request: RunnerRequestFn) {
  return {
    memoIndex: (signal?: AbortSignal) => request<MemoIndexResponse>('/api/memos/index', { signal }, { hub: true }),
    memos: (query: ListMemosQuery = {}, signal?: AbortSignal) =>
      request<ListMemosResponse>(
        `/api/memos${qs({
          type: query.type,
          runnerId: query.runnerId,
          projectPath: query.projectPath,
          sessionId: query.sessionId,
          targetKey: query.targetKey,
          tag: query.tag,
          q: query.q,
          pinned: query.pinned === undefined ? undefined : query.pinned ? '1' : '0',
          done: query.done === undefined ? undefined : query.done ? '1' : '0',
          limit: query.limit,
          offset: query.offset,
        })}`,
        { signal },
        { hub: true },
      ),
    cascadeMemos: (query: CascadeMemosQuery, signal?: AbortSignal) =>
      request<CascadeMemosResponse>(
        `/api/memos/cascade${qs({
          runnerId: query.runnerId,
          projectPath: query.projectPath,
          sessionId: query.sessionId,
        })}`,
        { signal },
        { hub: true },
      ),
    memo: (id: string, signal?: AbortSignal) =>
      request<{ memo: MemoItem }>(`/api/memos/${encodeURIComponent(id)}`, { signal }, { hub: true }),
    createMemo: (body: CreateMemoRequest) =>
      request<{ memo: MemoItem }>('/api/memos', { method: 'POST', body: JSON.stringify(body) }, { hub: true }),
    updateMemo: (id: string, body: UpdateMemoRequest) =>
      request<{ memo: MemoItem }>(
        `/api/memos/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify(body) },
        { hub: true },
      ),
    deleteMemo: (id: string) =>
      request<{ ok: true }>(`/api/memos/${encodeURIComponent(id)}`, { method: 'DELETE' }, { hub: true }),
  }
}
