import {
  extractMemoTags,
  memoTargetKey,
  summarizeMemo,
  type CreateMemoRequest,
  type MemoIndexEntry,
  type MemoItem,
  type MemoSummary,
  type MemoTargetType,
  type UpdateMemoRequest,
} from '@aiveos/protocol'
import { ApiError } from './apiClient/http'

export function isMemoVaultLockedError(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.status === 401 ||
      err.status === 423 ||
      err.code === 'memo_vault_locked' ||
      err.code === 'memo_vault_uninitialized')
  )
}

export function isMemoVaultUninitializedError(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'memo_vault_uninitialized'
}

export function extractMemoConflict(err: unknown): MemoItem | null {
  if (!(err instanceof ApiError) || err.status !== 409 || err.code !== 'memo_version_conflict') return null
  const candidate = err.details?.memo
  if (candidate && typeof candidate === 'object' && typeof (candidate as MemoItem).id === 'string') {
    return candidate as MemoItem
  }
  return null
}

export function formatMemoError(err: unknown, fallback = '操作失败'): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'invalid_passphrase':
        return '口令不正确，请重试'
      case 'invalid_recovery_key':
        return '恢复密钥无效，请核对后重试'
      case 'invalid_passphrase_length':
      case 'passphrase_too_short':
        return '口令长度至少 8 位'
      case 'passphrase_too_long':
        return '口令长度不能超过 256 位'
      case 'passphrase_common_weak':
        return '该口令过于常见，请换一个更独特的口令'
      case 'passphrase_too_repetitive':
        return '字符过于重复，请增加不同的字符'
      case 'passphrase_sequential_pattern':
        return '不能使用连续数字、字母或键盘连打'
      case 'passphrase_needs_variety':
        return '8～11 位需混合至少 2 类字符（如字母+数字），或设为 12 位以上'
      case 'memo_vault_uninitialized':
        return '备忘录已启用强制加密，请先设置加密口令'
      case 'memo_vault_locked':
        return '备忘录保险库已锁定，请先输入口令解锁'
      case 'invalid_memo_challenge':
      case 'invalid_memo_proof':
        return '本次解锁验证已失效，请刷新后重试'
      case 'memo_encryption_mismatch':
      case 'untrusted_origin':
      case 'secure_context_required':
        return '无法使用当前连接，请通过 HTTPS 或在本机打开 localhost'
      case 'memo_limit_reached':
        return '备忘录数量已达上限，请清理回收站后重试'
      case 'memo_capacity':
        return '当前服务繁忙，请稍后重试'
      case 'memo_vault_already_enabled':
        return '已初始化加密保险库'
      case 'memo_version_conflict':
        return '该备忘录已在其他设备或标签页被更新'
      case 'memo_not_found':
        return '备忘录不存在或已被彻底删除'
      case 'too_many_attempts': {
        const ms = typeof err.details?.retryAfterMs === 'number' ? err.details.retryAfterMs : 60_000
        const secs = Math.max(1, Math.ceil(ms / 1000))
        return `尝试次数过多，请 ${secs} 秒后再试`
      }
      default:
        return err.message || fallback
    }
  }
  return err instanceof Error ? err.message : fallback
}

export function recomputeMemoIndex(summaries: Record<string, MemoSummary>): {
  byTargetKey: Record<string, MemoIndexEntry>
  total: number
  open: number
} {
  const byTargetKey: Record<string, MemoIndexEntry> = {}
  let total = 0
  let open = 0
  for (const item of Object.values(summaries)) {
    if (item.deletedAt != null) continue
    const entry = byTargetKey[item.targetKey] ?? { total: 0, open: 0 }
    entry.total += 1
    if (!item.done) entry.open += 1
    byTargetKey[item.targetKey] = entry
    total += 1
    if (!item.done) open += 1
  }
  return { byTargetKey, total, open }
}

export function sortMemoSummaries(a: MemoSummary, b: MemoSummary): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  if (a.done !== b.done) return a.done ? 1 : -1
  return b.updatedAt - a.updatedAt
}

export interface LocalMemoFilter {
  type?: MemoTargetType | 'all'
  runnerId?: string
  targetKey?: string
  tag?: string
  q?: string
  onlyPinned?: boolean
  onlyOpen?: boolean
}

export function filterMemoSummaries(summaries: Record<string, MemoSummary>, filter: LocalMemoFilter): MemoSummary[] {
  const needle = filter.q?.trim().toLocaleLowerCase('en-US')
  const normalizedTag = filter.tag?.trim().replace(/^#/, '').toLocaleLowerCase('en-US')
  const out: MemoSummary[] = []

  for (const item of Object.values(summaries)) {
    if (item.deletedAt != null) continue
    if (filter.targetKey && item.targetKey !== filter.targetKey) continue
    if (filter.type && filter.type !== 'all' && item.target.type !== filter.type) continue
    if (filter.runnerId && (item.target.type === 'global' || item.target.runnerId !== filter.runnerId)) continue
    if (filter.onlyPinned && !item.pinned) continue
    if (filter.onlyOpen && item.done) continue
    if (normalizedTag && !item.tags.includes(normalizedTag)) continue
    if (needle) {
      const hay = [
        item.title,
        item.snippet,
        item.tags.join(' '),
        item.targetSnapshot?.runnerName ?? '',
        item.targetSnapshot?.projectName ?? '',
        item.targetSnapshot?.sessionTitle ?? '',
      ]
        .join('\n')
        .toLocaleLowerCase('en-US')
      if (!hay.includes(needle)) continue
    }
    out.push(item)
  }

  out.sort(sortMemoSummaries)
  return out
}

export function buildOptimisticMemo(localId: string, body: CreateMemoRequest): MemoItem {
  const now = Date.now()
  const content = body.content ?? ''
  return {
    id: localId,
    target: body.target,
    targetKey: memoTargetKey(body.target),
    ...(body.targetSnapshot ? { targetSnapshot: body.targetSnapshot } : {}),
    ...(body.title?.trim() ? { title: body.title.trim() } : {}),
    content,
    tags: extractMemoTags(content),
    pinned: body.pinned === true,
    done: body.done === true,
    version: 1,
    syncSeq: 0,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  }
}

export function applyOptimisticMemoPatch(
  existing: MemoItem | undefined,
  summary: MemoSummary | undefined,
  patch: UpdateMemoRequest,
): { item?: MemoItem; summary: MemoSummary } | null {
  const now = Date.now()
  if (existing) {
    const target = patch.target ?? existing.target
    const content = patch.content ?? existing.content
    const title =
      patch.title === null ? undefined : patch.title !== undefined ? patch.title.trim() || undefined : existing.title
    const nextItem: MemoItem = {
      ...existing,
      target,
      targetKey: memoTargetKey(target),
      ...(patch.targetSnapshot !== undefined ? { targetSnapshot: patch.targetSnapshot } : {}),
      title,
      content,
      tags: patch.content !== undefined ? extractMemoTags(content) : existing.tags,
      pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : existing.pinned,
      done: patch.done !== undefined ? Boolean(patch.done) : existing.done,
      updatedAt: now,
    }
    return { item: nextItem, summary: summarizeMemo(nextItem) }
  }
  if (summary) {
    const target = patch.target ?? summary.target
    const nextSummary: MemoSummary = {
      ...summary,
      target,
      targetKey: memoTargetKey(target),
      ...(patch.targetSnapshot !== undefined ? { targetSnapshot: patch.targetSnapshot } : {}),
      pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : summary.pinned,
      done: patch.done !== undefined ? Boolean(patch.done) : summary.done,
      updatedAt: now,
    }
    return { summary: nextSummary }
  }
  return null
}
