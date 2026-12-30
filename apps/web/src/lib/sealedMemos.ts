import {
  summarizeMemo,
  type CascadeMemosQuery,
  type CreateMemoRequest,
  type ImportMemosRequest,
  type ListMemosQuery,
  type MemoItem,
  type MemoSummary,
  type MemoSyncResponse,
  type SealedMemoRow,
  type SealedMemoSync,
  type SealedMemoWrite,
  type UpdateMemoRequest,
} from '@aiveos/protocol'
import {
  buildCascadeResult,
  filterMemos,
  validateContent,
  validateSnapshot,
  validateTarget,
  validateTitle,
} from '@aiveos/protocol/memo-domain'
import { ApiError, qs, type RunnerRequestFn } from './apiClient/http'
import { openMemo, sealMemo, type MemoSecrets } from './memoCrypto'
import { BACKUP_TOO_LARGE, MAX_BACKUP_BYTES, backupHeader } from './memoBackupFormat'
import { memoSessionSignal } from './memoSession'
import { buildOptimisticMemo, applyOptimisticMemoPatch, extractMemoConflict } from './memoStoreHelpers'

type Entry = MemoSummary & { fingerprint: string }
const path = '/api/memos/sealed/'
const BATCH = 32

function toMemo(value: CreateMemoRequest) {
  const id = `memo_${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`
  return buildOptimisticMemo(id, {
    target: validateTarget(value.target),
    targetSnapshot: validateSnapshot(value.targetSnapshot),
    title: validateTitle(value.title),
    content: validateContent(value.content ?? ''),
    pinned: value.pinned,
  })
}

async function summaryFor(keys: MemoSecrets, item: MemoItem): Promise<Entry> {
  const bytes = new TextEncoder().encode(JSON.stringify([item.targetKey, item.title ?? '', item.content]))
  const digest = await keys.cipher.digest(bytes)
  return { ...summarizeMemo(item), fingerprint: btoa(String.fromCharCode(...new Uint8Array(digest))) }
}

function conflict(memo: MemoItem) {
  return new ApiError('memo_version_conflict', 409, 'memo_version_conflict', { memo })
}

// A write may have reached the Hub even when its response never reached the editor.
function alreadySaved(item: MemoItem, patch: UpdateMemoRequest) {
  return (
    patch.expectedVersion !== undefined &&
    item.version > patch.expectedVersion &&
    patch.content !== undefined &&
    item.content === patch.content &&
    patch.title !== undefined &&
    (item.title ?? '') === (patch.title?.trim() ?? '') &&
    (patch.pinned === undefined || item.pinned === patch.pinned) &&
    patch.target === undefined &&
    patch.targetSnapshot === undefined
  )
}

export function createSealedMemos(request: RunnerRequestFn, keys: MemoSecrets, epoch: string) {
  // Keep only compact projections and a bounded body cache for repeated local searches.
  const index = new Map<string, Entry>()
  const bodies = new Map<string, MemoItem>()
  const updates = new Map<string, Promise<{ memo: MemoItem }>>()
  let cursor = 0

  function remember(item: MemoItem) {
    const cached = bodies.get(item.id)
    if (cached && cached.syncSeq > item.syncSeq) return cached
    bodies.delete(item.id)
    if (bodies.size >= 100) {
      const oldest = bodies.keys().next().value
      if (oldest) bodies.delete(oldest)
    }
    bodies.set(item.id, item)
    return item
  }

  async function decode(row: SealedMemoRow) {
    const memo = await openMemo<MemoItem>(keys, row, 'body', row.body)
    return { ...memo, id: row.id, version: row.version, syncSeq: row.syncSeq, deletedAt: row.deletedAt }
  }

  async function syncMemos(sinceSeq = 0, limit = 500, signal?: AbortSignal): Promise<MemoSyncResponse> {
    const session = memoSessionSignal()
    const delta = await request<SealedMemoSync>(`${path}sync${qs({ sinceSeq, limit })}`, { signal })
    if (delta.vaultEpoch !== epoch) throw new ApiError('memo_vault_locked', 423, 'memo_vault_locked')
    const decoded = await Promise.all(
      delta.changes.map(async (row) => {
        if (row.summary === null) return null
        const entry = await openMemo<Entry>(keys, row, 'summary', row.summary)
        return { ...entry, id: row.id, version: row.version, syncSeq: row.syncSeq, deletedAt: row.deletedAt }
      }),
    )
    session.throwIfAborted()
    signal?.throwIfAborted()
    const upserts: MemoSummary[] = []
    const deletedIds: string[] = []
    for (const [i, row] of delta.changes.entries()) {
      const entry = decoded[i]
      if (!entry || entry.deletedAt != null) deletedIds.push(row.id)
      else upserts.push(entry)
      if ((index.get(row.id)?.syncSeq ?? 0) > row.syncSeq || row.syncSeq <= cursor) continue
      if (entry) index.set(row.id, entry)
      else index.delete(row.id)
      if (bodies.get(row.id)?.syncSeq !== row.syncSeq) bodies.delete(row.id)
    }
    if (sinceSeq <= cursor) cursor = Math.max(cursor, delta.latestSeq)
    return { latestSeq: delta.latestSeq, hasMore: delta.hasMore, vaultEpoch: epoch, upserts, deletedIds }
  }

  async function refresh(signal?: AbortSignal) {
    const session = memoSessionSignal()
    while (true) {
      const since = cursor
      const delta = await syncMemos(since, 500, signal)
      session.throwIfAborted()
      if (!delta.hasMore) return
      if (cursor <= since) throw new Error('memo_invalid_cursor')
    }
  }

  async function read(ids: string[], signal?: AbortSignal) {
    const session = memoSessionSignal()
    const { rows } = await request<{ rows: SealedMemoRow[] }>(`${path}read`, {
      method: 'POST',
      body: JSON.stringify({ ids }),
      signal,
    })
    const items = await Promise.all(rows.map(decode))
    session.throwIfAborted()
    signal?.throwIfAborted()
    return new Map(items.map((item) => [item.id, remember(item)]))
  }

  async function memo(id: string, signal?: AbortSignal) {
    const item = (await read([id], signal)).get(id)
    if (!item || item.deletedAt != null) throw new ApiError('memo_not_found', 404, 'memo_not_found')
    return { memo: item }
  }

  async function* batches(entries: MemoSummary[], signal?: AbortSignal) {
    const session = memoSessionSignal()
    for (let i = 0; i < entries.length; i += BATCH) {
      session.throwIfAborted()
      signal?.throwIfAborted()
      const group = entries.slice(i, i + BATCH)
      const found = new Map<string, MemoItem>()
      const missing: string[] = []
      for (const entry of group) {
        const item = bodies.get(entry.id)
        if (item?.syncSeq === entry.syncSeq) found.set(item.id, item)
        else missing.push(entry.id)
      }
      if (missing.length) for (const [id, item] of await read(missing, signal)) found.set(id, item)
      session.throwIfAborted()
      yield group.flatMap((entry) => {
        const item = found.get(entry.id)
        return item && (item.deletedAt != null) === (entry.deletedAt != null) ? [item] : []
      })
    }
  }

  async function load(entries: MemoSummary[], signal?: AbortSignal) {
    const data: MemoItem[] = []
    for await (const batch of batches(entries, signal)) data.push(...batch)
    return data
  }

  async function memoSummaries(query: ListMemosQuery = {}, signal?: AbortSignal) {
    await refresh(signal)
    const offset = Math.max(0, query.offset ?? 0)
    const limit = Math.min(500, Math.max(1, query.limit ?? 100))
    const candidates = filterMemos(index.values(), { ...query, q: undefined })
    if (!query.q?.trim()) return { data: candidates.slice(offset, offset + limit), total: candidates.length }
    let total = 0
    const data: MemoSummary[] = []
    for await (const batch of batches(candidates, signal)) {
      for (const item of filterMemos(batch, query)) {
        if (total++ >= offset && data.length < limit) data.push(summarizeMemo(item))
      }
    }
    return { data, total }
  }

  async function memos(query: ListMemosQuery = {}, signal?: AbortSignal) {
    const page = await memoSummaries(query, signal)
    return { data: await load(page.data, signal), total: page.total }
  }

  async function cascadeMemos(query: CascadeMemosQuery, signal?: AbortSignal) {
    await refresh(signal)
    const groups = buildCascadeResult(index.values(), query)
    const items = await load([...groups.session, ...groups.project, ...groups.runner], signal)
    return buildCascadeResult(items, query)
  }

  async function write(items: MemoItem[], signal?: AbortSignal) {
    const session = memoSessionSignal()
    const summaries = await Promise.all(items.map((item) => summaryFor(keys, item)))
    const rows: SealedMemoWrite[] = await Promise.all(
      items.map(async (item, i) => ({
        id: item.id,
        version: item.version,
        summary: await sealMemo(keys, item, 'summary', summaries[i]),
        body: await sealMemo(keys, item, 'body', item),
      })),
    )
    session.throwIfAborted()
    try {
      const { saved } = await request<{ saved: { id: string; syncSeq: number }[] }>(`${path}write`, {
        method: 'POST',
        body: JSON.stringify({ rows }),
        signal,
      })
      session.throwIfAborted()
      return items.map((item, i) => {
        if (saved[i]?.id !== item.id) throw new Error('invalid_memo_response')
        const syncSeq = saved[i].syncSeq
        // A newer read may already have completed while this acknowledgement was in transit.
        const latest = remember({ ...item, syncSeq })
        if (latest.version !== item.version) throw conflict(latest)
        if ((index.get(item.id)?.syncSeq ?? 0) <= syncSeq) index.set(item.id, { ...summaries[i], syncSeq })
        return latest
      })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'memo_version_conflict' && err.details?.current)
        throw conflict(await decode(err.details.current as SealedMemoRow))
      throw err
    }
  }

  async function createMemo(input: CreateMemoRequest) {
    return { memo: (await write([toMemo(input)]))[0] }
  }

  async function applyUpdate(id: string, patch: UpdateMemoRequest) {
    const session = memoSessionSignal()
    let current = bodies.get(id) ?? (await memo(id)).memo
    session.throwIfAborted()
    if (patch.expectedVersion !== undefined && patch.expectedVersion !== current.version) {
      const remote = (await memo(id)).memo
      session.throwIfAborted()
      if (alreadySaved(remote, patch)) return { memo: remote }
      if (remote.version !== patch.expectedVersion) throw conflict(remote)
      current = remote
    }
    const next = applyOptimisticMemoPatch(current, undefined, patch)?.item
    if (!next) throw new ApiError('memo_not_found', 404, 'memo_not_found')
    next.version += 1
    next.target = validateTarget(next.target)
    next.title = validateTitle(next.title)
    next.content = validateContent(next.content)
    next.targetSnapshot = validateSnapshot(patch.target && !patch.targetSnapshot ? undefined : next.targetSnapshot)
    try {
      return { memo: (await write([next]))[0] }
    } catch (err) {
      session.throwIfAborted()
      const remote = extractMemoConflict(err)
      if (!remote || remote.id !== id) throw err
      const latest = remember(remote)
      if (alreadySaved(latest, patch)) return { memo: latest }
      throw conflict(latest)
    }
  }

  // Pinning, outbox retries and editor saves all share the same version counter.
  async function updateMemo(id: string, patch: UpdateMemoRequest) {
    const session = memoSessionSignal()
    const previous = updates.get(id)
    const run = () => {
      session.throwIfAborted()
      return applyUpdate(id, patch)
    }
    const task = previous ? previous.then(run, run) : run()
    updates.set(id, task)
    try {
      return await task
    } finally {
      if (updates.get(id) === task) updates.delete(id)
    }
  }

  async function trash(id: string, action: 'delete' | 'purge' | 'restore') {
    const result = await request<{ ok: true }>(`${path}trash`, { method: 'POST', body: JSON.stringify({ id, action }) })
    bodies.delete(id)
    return result
  }

  async function importMemos({ memos }: ImportMemosRequest, signal?: AbortSignal) {
    const session = signal ? AbortSignal.any([memoSessionSignal(), signal]) : memoSessionSignal()
    await refresh(session)
    const seen = new Set(
      [...index.values()].filter((entry) => entry.deletedAt == null).map((entry) => entry.fingerprint),
    )
    let imported = 0
    let pending: MemoItem[] = []
    let chars = 0
    const flush = async () => {
      if (!pending.length) return
      session.throwIfAborted()
      await write(pending, session)
      imported += pending.length
      pending = []
      chars = 0
    }
    for (const raw of memos) {
      session.throwIfAborted()
      if (!raw || typeof raw !== 'object' || (raw.id && index.has(raw.id))) continue
      let item: MemoItem
      try {
        item = toMemo({ ...raw, target: raw.target ?? { type: 'global' }, content: raw.content ?? '' })
      } catch {
        continue
      }
      if (raw.createdAt && Number.isFinite(raw.createdAt)) item.createdAt = raw.createdAt
      if (raw.updatedAt && Number.isFinite(raw.updatedAt)) item.updatedAt = raw.updatedAt
      const { fingerprint } = await summaryFor(keys, item)
      if (seen.has(fingerprint)) continue
      seen.add(fingerprint)
      pending.push(item)
      chars += JSON.stringify(item).length
      if (pending.length >= 50 || chars >= 192 * 1024) await flush()
    }
    await flush()
    return { imported, skipped: memos.length - imported }
  }

  async function exportJsonl(signal?: AbortSignal) {
    await refresh(signal)
    const entries = filterMemos(index.values(), {})
    const parts = [new Blob([backupHeader(entries.length)])]
    let size = parts[0].size
    let count = 0
    for await (const batch of batches(entries, signal)) {
      const part = new Blob(batch.map((item) => `${JSON.stringify(item)}\n`))
      size += part.size
      if (size > MAX_BACKUP_BYTES) throw new Error(BACKUP_TOO_LARGE)
      parts.push(part)
      count += batch.length
    }
    if (count !== entries.length) throw new Error('导出期间备忘录发生变化，请重试')
    return new Blob(parts, { type: 'application/x-ndjson' })
  }

  return {
    syncMemos,
    memos,
    memoSummaries,
    cascadeMemos,
    memo,
    createMemo,
    updateMemo,
    deleteMemo: (id: string, permanent = false) => trash(id, permanent ? 'purge' : 'delete'),
    async restoreMemo(id: string) {
      const session = memoSessionSignal()
      await trash(id, 'restore')
      session.throwIfAborted()
      return memo(id)
    },
    emptyMemoTrash: async () => {
      const res = await request<{ ok: true; deleted: number }>(`${path}trash`, { method: 'DELETE' })
      bodies.clear()
      return res
    },
    importMemos,
    exportJsonl,
    dispose() {
      keys.data.dispose()
      updates.clear()
      bodies.clear()
      index.clear()
    },
  }
}
