import { memoTargetKey, normalizeMemoPath } from './memoHelpers.mjs'

const MAX_CONTENT_BYTES = 64 * 1024
const MAX_TITLE_LEN = 200
const MAX_ID_LEN = 256
const MAX_PATH_LEN = 2048
const VALID_TYPES = new Set(['runner', 'project', 'session', 'global'])
export class MemoStoreError extends Error {
  statusCode
  details
  constructor(message, statusCode = 400, details) {
    super(message)
    this.statusCode = statusCode
    this.details = details
    this.name = 'MemoStoreError'
  }
}
export function validateTarget(raw) {
  if (!raw || typeof raw !== 'object') throw new MemoStoreError('invalid_memo_target')
  const candidate = raw
  const type = candidate.type
  if (typeof type !== 'string' || !VALID_TYPES.has(type)) {
    throw new MemoStoreError('invalid_memo_target_type')
  }
  if (type === 'global') return { type: 'global' }
  const runnerId = typeof candidate.runnerId === 'string' ? candidate.runnerId.trim() : ''
  if (!runnerId || runnerId.length > MAX_ID_LEN) throw new MemoStoreError('invalid_memo_runner_id')
  if (type === 'runner') return { type: 'runner', runnerId }
  if (type === 'project') {
    const projectPath = typeof candidate.projectPath === 'string' ? candidate.projectPath.trim() : ''
    if (!projectPath || projectPath.length > MAX_PATH_LEN) throw new MemoStoreError('invalid_memo_project_path')
    return { type: 'project', runnerId, projectPath }
  }
  const sessionId = typeof candidate.sessionId === 'string' ? candidate.sessionId.trim() : ''
  if (!sessionId || sessionId.length > MAX_ID_LEN) throw new MemoStoreError('invalid_memo_session_id')
  return { type: 'session', runnerId, sessionId }
}
export function validateSnapshot(raw) {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object') throw new MemoStoreError('invalid_memo_snapshot')
  const candidate = raw
  const out = {}
  const pick = (key, max) => {
    const value = candidate[key]
    if (typeof value === 'string' && value.trim()) out[key] = value.trim().slice(0, max)
  }
  pick('runnerName', 120)
  pick('projectName', 200)
  pick('projectPath', MAX_PATH_LEN)
  pick('sessionTitle', 300)
  return Object.keys(out).length ? out : undefined
}
export function validateTitle(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw !== 'string') throw new MemoStoreError('invalid_memo_title')
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed.length > MAX_TITLE_LEN) throw new MemoStoreError('memo_title_too_long')
  return trimmed
}
export function validateContent(raw) {
  if (typeof raw !== 'string') throw new MemoStoreError('invalid_memo_content')
  if (new TextEncoder().encode(raw).byteLength > MAX_CONTENT_BYTES) throw new MemoStoreError('memo_content_too_large')
  return raw
}
export function sortMemos(a, b) {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  if (a.done !== b.done) return a.done ? 1 : -1
  return b.updatedAt - a.updatedAt
}
export function filterMemos(items, query) {
  const wantTrashed = query.trashed === true
  const normalizedTag = query.tag?.trim().replace(/^#/, '').toLocaleLowerCase('en-US')
  const needle = query.q?.trim().toLocaleLowerCase('en-US')
  const projectTargetKey =
    query.projectPath && query.runnerId
      ? `project:${query.runnerId}:${normalizeMemoPath(query.projectPath)}`
      : undefined
  const matched = []
  for (const item of items) {
    if ((item.deletedAt != null) !== wantTrashed) continue
    if (query.targetKey) {
      if (item.targetKey !== query.targetKey) continue
    } else {
      if (query.type && VALID_TYPES.has(query.type) && item.target.type !== query.type) continue
      if (query.runnerId && (item.target.type === 'global' || item.target.runnerId !== query.runnerId)) continue
      if (projectTargetKey && item.targetKey !== projectTargetKey) continue
      if (query.sessionId && (item.target.type !== 'session' || item.target.sessionId !== query.sessionId)) continue
    }
    if (query.pinned !== undefined && item.pinned !== query.pinned) continue
    if (query.done !== undefined && item.done !== query.done) continue
    if (normalizedTag && !item.tags.includes(normalizedTag)) continue
    if (needle) {
      const hay = [
        item.title ?? '',
        item.content,
        item.tags.join(' '),
        item.targetSnapshot?.runnerName ?? '',
        item.targetSnapshot?.projectName ?? '',
        item.targetSnapshot?.sessionTitle ?? '',
      ]
        .join('\n')
        .toLocaleLowerCase('en-US')
      if (!hay.includes(needle)) continue
    }
    matched.push(item)
  }
  if (wantTrashed) matched.sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
  else matched.sort(sortMemos)
  return matched
}
export function buildCascadeResult(items, query) {
  const runnerId = query.runnerId?.trim()
  if (!runnerId) throw new MemoStoreError('invalid_memo_runner_id')
  const runnerKey = memoTargetKey({ type: 'runner', runnerId })
  const projectKey = query.projectPath?.trim()
    ? memoTargetKey({ type: 'project', runnerId, projectPath: query.projectPath.trim() })
    : undefined
  const sessionKey = query.sessionId?.trim()
    ? memoTargetKey({ type: 'session', runnerId, sessionId: query.sessionId.trim() })
    : undefined
  const result = { session: [], project: [], runner: [] }
  for (const item of items) {
    if (item.deletedAt != null) continue
    if (sessionKey && item.targetKey === sessionKey) result.session.push(item)
    else if (projectKey && item.targetKey === projectKey) result.project.push(item)
    else if (item.targetKey === runnerKey) result.runner.push(item)
  }
  result.session.sort(sortMemos)
  result.project.sort(sortMemos)
  result.runner.sort(sortMemos)
  return result
}
