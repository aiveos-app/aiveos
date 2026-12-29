import crypto from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  CascadeMemosQuery,
  CascadeMemosResponse,
  CreateMemoRequest,
  ListMemosQuery,
  ListMemosResponse,
  MemoIndexEntry,
  MemoIndexResponse,
  MemoItem,
  MemoTarget,
  MemoTargetSnapshot,
  MemoTargetType,
  UpdateMemoRequest,
} from '@aiveos/protocol'
import { extractMemoTags, memoTargetKey, normalizeMemoPath } from '@aiveos/protocol/memos'

const MAX_MEMOS = 5000
const MAX_CONTENT_BYTES = 64 * 1024
const MAX_TITLE_LEN = 200
const MAX_ID_LEN = 256
const MAX_PATH_LEN = 2048
const MAX_LIMIT = 200
const DEFAULT_LIMIT = 100
const VALID_TYPES = new Set<MemoTargetType>(['runner', 'project', 'session', 'global'])

interface MemoRow {
  id: string
  target_type: MemoTargetType
  runner_id: string | null
  project_path: string | null
  session_id: string | null
  target_key: string
  target_snapshot_json: string | null
  title: string | null
  content: string
  tags_json: string
  pinned: number
  done: number
  created_at: number
  updated_at: number
}

export class MemoStoreError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
  ) {
    super(message)
    this.name = 'MemoStoreError'
  }
}

function validateTarget(raw: unknown): MemoTarget {
  if (!raw || typeof raw !== 'object') throw new MemoStoreError('invalid_memo_target')
  const candidate = raw as Record<string, unknown>
  const type = candidate.type
  if (typeof type !== 'string' || !VALID_TYPES.has(type as MemoTargetType)) {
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

function validateSnapshot(raw: unknown): MemoTargetSnapshot | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object') throw new MemoStoreError('invalid_memo_snapshot')
  const candidate = raw as Record<string, unknown>
  const out: MemoTargetSnapshot = {}
  const pick = (key: keyof MemoTargetSnapshot, max: number) => {
    const value = candidate[key]
    if (typeof value === 'string' && value.trim()) out[key] = value.trim().slice(0, max)
  }
  pick('runnerName', 120)
  pick('projectName', 200)
  pick('projectPath', MAX_PATH_LEN)
  pick('sessionTitle', 300)
  return Object.keys(out).length ? out : undefined
}

function validateTitle(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw !== 'string') throw new MemoStoreError('invalid_memo_title')
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed.length > MAX_TITLE_LEN) throw new MemoStoreError('memo_title_too_long')
  return trimmed
}

function validateContent(raw: unknown): string {
  if (typeof raw !== 'string') throw new MemoStoreError('invalid_memo_content')
  if (Buffer.byteLength(raw, 'utf8') > MAX_CONTENT_BYTES) throw new MemoStoreError('memo_content_too_large')
  return raw
}

function rowToMemo(row: MemoRow): MemoItem {
  let target: MemoTarget
  switch (row.target_type) {
    case 'runner':
      target = { type: 'runner', runnerId: row.runner_id ?? '' }
      break
    case 'project':
      target = { type: 'project', runnerId: row.runner_id ?? '', projectPath: row.project_path ?? '' }
      break
    case 'session':
      target = { type: 'session', runnerId: row.runner_id ?? '', sessionId: row.session_id ?? '' }
      break
    default:
      target = { type: 'global' }
      break
  }
  let targetSnapshot: MemoTargetSnapshot | undefined
  if (row.target_snapshot_json) {
    try {
      targetSnapshot = JSON.parse(row.target_snapshot_json) as MemoTargetSnapshot
    } catch {
      targetSnapshot = undefined
    }
  }
  let tags: string[] = []
  try {
    const parsed = JSON.parse(row.tags_json) as unknown
    if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string')
  } catch {
    tags = []
  }
  return {
    id: row.id,
    target,
    targetKey: row.target_key,
    ...(targetSnapshot ? { targetSnapshot } : {}),
    ...(row.title ? { title: row.title } : {}),
    content: row.content,
    tags,
    pinned: row.pinned === 1,
    done: row.done === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class MemoStore {
  #sqlite: DatabaseSync

  constructor(stateDir?: string) {
    if (stateDir) mkdirSync(stateDir, { recursive: true })
    this.#sqlite = new DatabaseSync(stateDir ? join(stateDir, 'memos.sqlite') : ':memory:')
    this.#initSchema()
  }

  #initSchema(): void {
    this.#sqlite.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      CREATE TABLE IF NOT EXISTS memos (
        id TEXT PRIMARY KEY,
        target_type TEXT NOT NULL,
        runner_id TEXT,
        project_path TEXT,
        session_id TEXT,
        target_key TEXT NOT NULL,
        target_snapshot_json TEXT,
        title TEXT,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        done INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memos_target_key ON memos(target_key, pinned DESC, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memos_type_updated ON memos(target_type, pinned DESC, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memos_runner_id ON memos(runner_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memos_updated ON memos(pinned DESC, updated_at DESC);
    `)
  }

  close(): void {
    this.#sqlite.close()
  }

  getIndex(): MemoIndexResponse {
    const rows = this.#sqlite
      .prepare(
        `SELECT target_key, COUNT(*) AS total, SUM(CASE WHEN done = 0 THEN 1 ELSE 0 END) AS open_count
         FROM memos
         GROUP BY target_key`,
      )
      .all() as unknown as { target_key: string; total: number; open_count: number }[]
    const byTargetKey: Record<string, MemoIndexEntry> = {}
    let total = 0
    let open = 0
    for (const row of rows) {
      const entry = { total: Number(row.total) || 0, open: Number(row.open_count) || 0 }
      byTargetKey[row.target_key] = entry
      total += entry.total
      open += entry.open
    }
    return { byTargetKey, total, open }
  }

  get(id: string): MemoItem | undefined {
    const row = this.#sqlite.prepare('SELECT * FROM memos WHERE id = ?').get(id) as unknown as MemoRow | undefined
    return row ? rowToMemo(row) : undefined
  }

  list(query: ListMemosQuery = {}): ListMemosResponse {
    const where: string[] = []
    const params: (string | number)[] = []

    if (query.targetKey) {
      where.push('target_key = ?')
      params.push(query.targetKey)
    } else {
      if (query.type && VALID_TYPES.has(query.type)) {
        where.push('target_type = ?')
        params.push(query.type)
      }
      if (query.runnerId) {
        where.push('runner_id = ?')
        params.push(query.runnerId)
      }
      if (query.projectPath && query.runnerId) {
        where.push('target_key = ?')
        params.push(`project:${query.runnerId}:${normalizeMemoPath(query.projectPath)}`)
      }
      if (query.sessionId) {
        where.push('session_id = ?')
        params.push(query.sessionId)
      }
    }
    if (query.pinned !== undefined) {
      where.push('pinned = ?')
      params.push(query.pinned ? 1 : 0)
    }
    if (query.done !== undefined) {
      where.push('done = ?')
      params.push(query.done ? 1 : 0)
    }
    if (query.tag) {
      const normalizedTag = query.tag.trim().replace(/^#/, '').toLocaleLowerCase('en-US')
      if (normalizedTag) {
        where.push('tags_json LIKE ?')
        params.push(`%"${normalizedTag.replace(/["%_\\]/g, '')}"%`)
      }
    }
    if (query.q?.trim()) {
      const needle = `%${query.q.trim().toLocaleLowerCase('en-US')}%`
      where.push(
        "(LOWER(COALESCE(title, '')) LIKE ? OR LOWER(content) LIKE ? OR LOWER(COALESCE(target_snapshot_json, '')) LIKE ? OR LOWER(tags_json) LIKE ?)",
      )
      params.push(needle, needle, needle, needle)
    }

    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const totalRow = this.#sqlite
      .prepare(`SELECT COUNT(*) AS count FROM memos ${whereClause}`)
      .get(...params) as unknown as { count: number }
    const limit = Math.min(MAX_LIMIT, Math.max(1, Number(query.limit) || DEFAULT_LIMIT))
    const offset = Math.max(0, Number(query.offset) || 0)

    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM memos ${whereClause}
         ORDER BY pinned DESC, done ASC, updated_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as MemoRow[]

    return { data: rows.map(rowToMemo), total: Number(totalRow?.count) || 0 }
  }

  listCascade(query: CascadeMemosQuery): CascadeMemosResponse {
    const runnerId = query.runnerId?.trim()
    if (!runnerId) throw new MemoStoreError('invalid_memo_runner_id')
    const keys: string[] = [memoTargetKey({ type: 'runner', runnerId })]
    const sessionKey = query.sessionId?.trim()
      ? memoTargetKey({ type: 'session', runnerId, sessionId: query.sessionId.trim() })
      : undefined
    const projectKey = query.projectPath?.trim()
      ? memoTargetKey({ type: 'project', runnerId, projectPath: query.projectPath.trim() })
      : undefined
    if (projectKey) keys.push(projectKey)
    if (sessionKey) keys.push(sessionKey)

    const placeholders = keys.map(() => '?').join(', ')
    const rows = this.#sqlite
      .prepare(
        `SELECT * FROM memos WHERE target_key IN (${placeholders})
         ORDER BY pinned DESC, done ASC, updated_at DESC`,
      )
      .all(...keys) as unknown as MemoRow[]

    const result: CascadeMemosResponse = { session: [], project: [], runner: [] }
    for (const row of rows) {
      const item = rowToMemo(row)
      if (row.target_key === sessionKey) result.session.push(item)
      else if (row.target_key === projectKey) result.project.push(item)
      else result.runner.push(item)
    }
    return result
  }

  create(input: Partial<CreateMemoRequest>): MemoItem {
    const countRow = this.#sqlite.prepare('SELECT COUNT(*) AS count FROM memos').get() as unknown as { count: number }
    if ((Number(countRow?.count) || 0) >= MAX_MEMOS) throw new MemoStoreError('memo_limit_reached', 409)

    const target = validateTarget(input?.target)
    const targetKey = memoTargetKey(target)
    const snapshot = validateSnapshot(input?.targetSnapshot)
    const title = validateTitle(input?.title)
    const content = validateContent(input?.content ?? '')
    const tags = extractMemoTags(content)
    const pinned = input?.pinned === true
    const done = input?.done === true
    const now = Date.now()
    const id = `memo_${crypto.randomBytes(8).toString('hex')}`

    this.#sqlite
      .prepare(
        `INSERT INTO memos (
          id, target_type, runner_id, project_path, session_id, target_key,
          target_snapshot_json, title, content, tags_json, pinned, done, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        target.type,
        target.type === 'global' ? null : target.runnerId,
        target.type === 'project' ? target.projectPath : null,
        target.type === 'session' ? target.sessionId : null,
        targetKey,
        snapshot ? JSON.stringify(snapshot) : null,
        title ?? null,
        content,
        JSON.stringify(tags),
        pinned ? 1 : 0,
        done ? 1 : 0,
        now,
        now,
      )
    const created = this.get(id)
    if (!created) throw new MemoStoreError('memo_create_failed', 500)
    return created
  }

  update(id: string, patch: Partial<UpdateMemoRequest>): MemoItem {
    const existing = this.get(id)
    if (!existing) throw new MemoStoreError('memo_not_found', 404)

    const target = patch.target !== undefined ? validateTarget(patch.target) : existing.target
    const targetKey = memoTargetKey(target)
    const snapshot =
      patch.targetSnapshot !== undefined
        ? validateSnapshot(patch.targetSnapshot)
        : patch.target !== undefined
          ? undefined
          : existing.targetSnapshot
    const title =
      patch.title === null ? undefined : patch.title !== undefined ? validateTitle(patch.title) : existing.title
    const content = patch.content !== undefined ? validateContent(patch.content) : existing.content
    const tags = patch.content !== undefined ? extractMemoTags(content) : existing.tags
    const pinned = patch.pinned !== undefined ? Boolean(patch.pinned) : existing.pinned
    const done = patch.done !== undefined ? Boolean(patch.done) : existing.done
    const updatedAt = Date.now()

    this.#sqlite
      .prepare(
        `UPDATE memos
         SET target_type = ?, runner_id = ?, project_path = ?, session_id = ?, target_key = ?,
             target_snapshot_json = ?, title = ?, content = ?, tags_json = ?,
             pinned = ?, done = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        target.type,
        target.type === 'global' ? null : target.runnerId,
        target.type === 'project' ? target.projectPath : null,
        target.type === 'session' ? target.sessionId : null,
        targetKey,
        snapshot ? JSON.stringify(snapshot) : null,
        title ?? null,
        content,
        JSON.stringify(tags),
        pinned ? 1 : 0,
        done ? 1 : 0,
        updatedAt,
        id,
      )
    const updated = this.get(id)
    if (!updated) throw new MemoStoreError('memo_not_found', 404)
    return updated
  }

  delete(id: string): boolean {
    const result = this.#sqlite.prepare('DELETE FROM memos WHERE id = ?').run(id)
    return Number(result.changes) > 0
  }
}
