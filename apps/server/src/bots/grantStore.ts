import crypto from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join, normalize, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  BotAction,
  BotAuditEntry,
  BotGrantScope,
  BotGrantSummary,
  BotSessionRecord,
  IssueBotGrantResponse,
  UpsertBotGrantRequest,
} from '@aiveos/protocol'
import type { SessionMcpServer } from '../providers/types.js'

const VALID_ACTIONS = new Set<BotAction>(['observe', 'read', 'send', 'create'])
const VALID_ID = /^[a-zA-Z0-9_-]{1,128}$/
const MAX_SESSIONS_PER_GRANT = 500
const MAX_PROJECTS_PER_GRANT = 100
const MAX_AUDIT_ROWS = 2000
const AUDIT_PRUNE_INTERVAL = 50
const GRANT_CACHE_MAX = 256

export class BotGrantError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
  ) {
    super(message)
    this.name = 'BotGrantError'
  }
}

export function hashBotSecret(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

export function normalizeProjectPath(value: string): string {
  const resolved = normalize(resolve(value))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function validateGrantInput(input: Partial<UpsertBotGrantRequest>): UpsertBotGrantRequest {
  if (!input || typeof input !== 'object') throw new BotGrantError('invalid_grant_payload')
  const { grantId, botId, botName, botRunnerId, targetRunnerId, scope, actions, expiresAt } = input
  if (grantId !== undefined && (typeof grantId !== 'string' || !VALID_ID.test(grantId)))
    throw new BotGrantError('invalid_grant_id')
  if (typeof botId !== 'string' || !VALID_ID.test(botId)) throw new BotGrantError('invalid_bot_id')
  if (typeof botName !== 'string' || !botName.trim() || botName.trim().length > 100)
    throw new BotGrantError('invalid_bot_name')
  if (typeof botRunnerId !== 'string' || !VALID_ID.test(botRunnerId)) throw new BotGrantError('invalid_bot_runner_id')
  if (typeof targetRunnerId !== 'string' || !VALID_ID.test(targetRunnerId))
    throw new BotGrantError('invalid_target_runner_id')
  if (!scope || typeof scope !== 'object' || !Array.isArray(scope.sessions))
    throw new BotGrantError('invalid_grant_scope')
  const sessions = [
    ...new Set(scope.sessions.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))),
  ]
  if (sessions.length > MAX_SESSIONS_PER_GRANT || sessions.some((id) => id.length > 256))
    throw new BotGrantError('invalid_grant_sessions')
  const projects = Array.isArray(scope.projects)
    ? [...new Set(scope.projects.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())))]
    : undefined
  if (projects && (projects.length > MAX_PROJECTS_PER_GRANT || projects.some((p) => p.length > 1024)))
    throw new BotGrantError('invalid_grant_projects')
  if (!Array.isArray(actions) || !actions.length) throw new BotGrantError('invalid_grant_actions')
  const uniqueActions = [...new Set(actions)]
  if (uniqueActions.some((action) => !VALID_ACTIONS.has(action))) throw new BotGrantError('invalid_grant_actions')
  if (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || expiresAt <= 0))
    throw new BotGrantError('invalid_grant_expiry')
  return {
    ...(grantId ? { grantId } : {}),
    botId,
    botName: botName.trim(),
    botRunnerId,
    targetRunnerId,
    scope: {
      sessions,
      ...(projects?.length ? { projects } : {}),
    },
    actions: uniqueActions,
    ...(expiresAt ? { expiresAt } : {}),
  }
}

interface GrantRow {
  grant_id: string
  bot_id: string
  bot_name: string
  bot_runner_id: string
  target_runner_id: string
  scope_json: string
  actions_json: string
  token_hash: string
  created_at: number
  updated_at: number
  expires_at: number | null
}

interface AuditRow {
  id: number
  at: number
  grant_id: string
  bot_id: string
  action: string
  session_id: string | null
  detail_json: string | null
}

interface RunnerBotSessionRow {
  session_id: string
  bot_id: string
  bot_name: string
  runner_id: string
  provider: string
  title: string
  cwd: string
  mcp_json: string
  created_at: number
  updated_at: number
}

export interface StoredRunnerBotSession extends BotSessionRecord {
  mcp: SessionMcpServer
}

function rowToSummary(row: GrantRow): BotGrantSummary {
  const scope = JSON.parse(row.scope_json) as BotGrantScope
  const actions = JSON.parse(row.actions_json) as BotAction[]
  return {
    grantId: row.grant_id,
    botId: row.bot_id,
    botName: row.bot_name,
    botRunnerId: row.bot_runner_id,
    targetRunnerId: row.target_runner_id,
    scope,
    actions,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.expires_at != null ? { expiresAt: row.expires_at } : {}),
  }
}

function cloneGrant(grant: BotGrantSummary): BotGrantSummary {
  return {
    ...grant,
    scope: {
      sessions: [...grant.scope.sessions],
      ...(grant.scope.projects ? { projects: [...grant.scope.projects] } : {}),
    },
    actions: [...grant.actions],
  }
}

export class BotGrantStore {
  #sqlite: DatabaseSync
  #botSessionIds = new Set<string>()
  #grantCache = new Map<string, BotGrantSummary>()
  #auditInsertCount = 0

  constructor(stateDir?: string) {
    if (stateDir) mkdirSync(stateDir, { recursive: true })
    this.#sqlite = new DatabaseSync(stateDir ? join(stateDir, 'bots-grants.sqlite') : ':memory:')
    this.#sqlite.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      CREATE TABLE IF NOT EXISTS bot_grants (
        grant_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        bot_name TEXT NOT NULL,
        bot_runner_id TEXT NOT NULL,
        target_runner_id TEXT NOT NULL,
        scope_json TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_bot_grants_bot_id ON bot_grants(bot_id);
      CREATE TABLE IF NOT EXISTS bot_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        grant_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        action TEXT NOT NULL,
        session_id TEXT,
        detail_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_bot_audit_at ON bot_audit(at DESC);
      CREATE TABLE IF NOT EXISTS runner_bot_sessions (
        session_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        bot_name TEXT NOT NULL,
        runner_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        title TEXT NOT NULL,
        cwd TEXT NOT NULL,
        mcp_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runner_bot_sessions_bot_id ON runner_bot_sessions(bot_id);
    `)
    const sessionRows = this.#sqlite.prepare('SELECT session_id FROM runner_bot_sessions').all() as unknown as {
      session_id: string
    }[]
    for (const row of sessionRows) this.#botSessionIds.add(row.session_id)
  }

  close(): void {
    this.#botSessionIds.clear()
    this.#grantCache.clear()
    this.#sqlite.close()
  }

  issueGrant(raw: Partial<UpsertBotGrantRequest>): IssueBotGrantResponse {
    const input = validateGrantInput(raw)
    const now = Date.now()
    const grantId = input.grantId ?? `grant_${crypto.randomBytes(12).toString('hex')}`
    const token = `abg_${crypto.randomBytes(32).toString('hex')}`
    const tokenHash = hashBotSecret(token)
    const existing = this.#sqlite.prepare('SELECT created_at FROM bot_grants WHERE grant_id = ?').get(grantId) as
      | { created_at: number }
      | undefined
    const createdAt = existing?.created_at ?? now
    this.#sqlite
      .prepare(
        `INSERT INTO bot_grants (
          grant_id, bot_id, bot_name, bot_runner_id, target_runner_id,
          scope_json, actions_json, token_hash, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(grant_id) DO UPDATE SET
          bot_id = excluded.bot_id,
          bot_name = excluded.bot_name,
          bot_runner_id = excluded.bot_runner_id,
          target_runner_id = excluded.target_runner_id,
          scope_json = excluded.scope_json,
          actions_json = excluded.actions_json,
          token_hash = excluded.token_hash,
          updated_at = excluded.updated_at,
          expires_at = excluded.expires_at`,
      )
      .run(
        grantId,
        input.botId,
        input.botName,
        input.botRunnerId,
        input.targetRunnerId,
        JSON.stringify(input.scope),
        JSON.stringify(input.actions),
        tokenHash,
        createdAt,
        now,
        input.expiresAt ?? null,
      )
    this.#grantCache.delete(grantId)
    const grant = this.getGrant(grantId)
    if (!grant) throw new Error('bot_grant_insert_failed')
    this.recordAudit(grantId, input.botId, existing ? 'grant.updated' : 'grant.issued', undefined, {
      sessions: input.scope.sessions.length,
      projects: input.scope.projects?.length ?? 0,
      actions: input.actions,
    })
    return { grant, token }
  }

  listGrants(): BotGrantSummary[] {
    const rows = this.#sqlite
      .prepare('SELECT * FROM bot_grants ORDER BY updated_at DESC')
      .all() as unknown as GrantRow[]
    return rows.map(rowToSummary)
  }

  getGrant(grantId: string): BotGrantSummary | undefined {
    const cached = this.#grantCache.get(grantId)
    if (cached) return cloneGrant(cached)
    const row = this.#sqlite.prepare('SELECT * FROM bot_grants WHERE grant_id = ?').get(grantId) as unknown as
      | GrantRow
      | undefined
    if (!row) return undefined
    const summary = rowToSummary(row)
    if (this.#grantCache.size >= GRANT_CACHE_MAX) {
      const oldest = this.#grantCache.keys().next().value
      if (oldest !== undefined) this.#grantCache.delete(oldest)
    }
    this.#grantCache.set(grantId, summary)
    return cloneGrant(summary)
  }

  revokeGrant(grantId: string): boolean {
    const existing = this.getGrant(grantId)
    if (!existing) return false
    const result = this.#sqlite.prepare('DELETE FROM bot_grants WHERE grant_id = ?').run(grantId)
    this.#grantCache.delete(grantId)
    if (result.changes > 0) {
      this.recordAudit(grantId, existing.botId, 'grant.revoked')
      return true
    }
    return false
  }

  addSessionToGrant(grantId: string, sessionId: string): BotGrantSummary | undefined {
    const existing = this.getGrant(grantId)
    if (!existing) return undefined
    if (existing.scope.sessions.includes(sessionId)) return existing
    const nextScope: BotGrantScope = {
      ...existing.scope,
      sessions: [...existing.scope.sessions, sessionId].slice(-MAX_SESSIONS_PER_GRANT),
    }
    this.#sqlite
      .prepare('UPDATE bot_grants SET scope_json = ?, updated_at = ? WHERE grant_id = ?')
      .run(JSON.stringify(nextScope), Date.now(), grantId)
    this.#grantCache.delete(grantId)
    return this.getGrant(grantId)
  }

  verifyToken(rawToken: unknown): BotGrantSummary | undefined {
    if (typeof rawToken !== 'string' || rawToken.length < 32 || rawToken.length > 256) return undefined
    const candidateHash = hashBotSecret(rawToken)
    const row = this.#sqlite.prepare('SELECT * FROM bot_grants WHERE token_hash = ?').get(candidateHash) as unknown as
      | GrantRow
      | undefined
    if (!row) return undefined
    const expected = Buffer.from(row.token_hash, 'hex')
    const supplied = Buffer.from(candidateHash, 'hex')
    if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return undefined
    if (row.expires_at != null && row.expires_at <= Date.now()) return undefined
    return rowToSummary(row)
  }

  hasAction(grant: BotGrantSummary, action: BotAction): boolean {
    return grant.actions.includes(action)
  }

  allowsSession(grant: BotGrantSummary, sessionId: string, action: BotAction): boolean {
    return this.hasAction(grant, action) && grant.scope.sessions.includes(sessionId)
  }

  allowsProject(grant: BotGrantSummary, cwd: string, action: BotAction): boolean {
    if (!this.hasAction(grant, action)) return false
    const projects = grant.scope.projects
    if (!projects?.length) return false
    const target = normalizeProjectPath(cwd)
    return projects.some((allowed) => normalizeProjectPath(allowed) === target)
  }

  recordAudit(
    grantId: string,
    botId: string,
    action: string,
    sessionId?: string,
    detail?: Record<string, unknown>,
  ): void {
    this.#sqlite
      .prepare(
        'INSERT INTO bot_audit (at, grant_id, bot_id, action, session_id, detail_json) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(Date.now(), grantId, botId, action, sessionId ?? null, detail ? JSON.stringify(detail) : null)
    this.#auditInsertCount++
    if (this.#auditInsertCount >= AUDIT_PRUNE_INTERVAL) {
      this.#auditInsertCount = 0
      this.#sqlite
        .prepare(
          `DELETE FROM bot_audit WHERE id <= (SELECT id FROM bot_audit ORDER BY id DESC LIMIT 1 OFFSET ${MAX_AUDIT_ROWS})`,
        )
        .run()
    }
  }

  listAudit(limit = 100): BotAuditEntry[] {
    const safeLimit = Math.max(1, Math.min(Math.floor(limit), 500))
    const rows = this.#sqlite
      .prepare('SELECT * FROM bot_audit ORDER BY id DESC LIMIT ?')
      .all(safeLimit) as unknown as AuditRow[]
    return rows.map((row) => ({
      id: row.id,
      at: row.at,
      grantId: row.grant_id,
      botId: row.bot_id,
      action: row.action,
      ...(row.session_id ? { sessionId: row.session_id } : {}),
      ...(row.detail_json ? { detail: JSON.parse(row.detail_json) as Record<string, unknown> } : {}),
    }))
  }

  registerBotSession(input: {
    sessionId: string
    botId: string
    botName: string
    runnerId: string
    provider: string
    title: string
    cwd: string
    mcp: SessionMcpServer
  }): StoredRunnerBotSession {
    const now = Date.now()
    this.#sqlite
      .prepare(
        `INSERT INTO runner_bot_sessions (
          session_id, bot_id, bot_name, runner_id, provider, title, cwd, mcp_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          bot_name = excluded.bot_name,
          title = excluded.title,
          mcp_json = excluded.mcp_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.sessionId,
        input.botId,
        input.botName,
        input.runnerId,
        input.provider,
        input.title,
        input.cwd,
        JSON.stringify(input.mcp),
        now,
        now,
      )
    this.#botSessionIds.add(input.sessionId)
    return this.getBotSession(input.sessionId) as StoredRunnerBotSession
  }

  getBotSession(sessionId: string): StoredRunnerBotSession | undefined {
    const row = this.#sqlite
      .prepare('SELECT * FROM runner_bot_sessions WHERE session_id = ?')
      .get(sessionId) as unknown as RunnerBotSessionRow | undefined
    if (!row) return undefined
    return {
      sessionId: row.session_id,
      botId: row.bot_id,
      botName: row.bot_name,
      runnerId: row.runner_id,
      provider: row.provider,
      title: row.title,
      cwd: row.cwd,
      mcp: JSON.parse(row.mcp_json) as SessionMcpServer,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  isBotSession(sessionId: string): boolean {
    return this.#botSessionIds.has(sessionId)
  }

  listBotSessions(botId?: string): BotSessionRecord[] {
    const rows = (botId
      ? this.#sqlite.prepare('SELECT * FROM runner_bot_sessions WHERE bot_id = ? ORDER BY updated_at DESC').all(botId)
      : this.#sqlite
          .prepare('SELECT * FROM runner_bot_sessions ORDER BY updated_at DESC')
          .all()) as unknown as RunnerBotSessionRow[]
    return rows.map((row) => ({
      sessionId: row.session_id,
      botId: row.bot_id,
      botName: row.bot_name,
      runnerId: row.runner_id,
      provider: row.provider,
      title: row.title,
      cwd: row.cwd,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  removeBotSession(sessionId: string): boolean {
    this.#botSessionIds.delete(sessionId)
    return this.#sqlite.prepare('DELETE FROM runner_bot_sessions WHERE session_id = ?').run(sessionId).changes > 0
  }

  removeBotSessionsByBot(botId: string): number {
    const rows = this.#sqlite
      .prepare('SELECT session_id FROM runner_bot_sessions WHERE bot_id = ?')
      .all(botId) as unknown as { session_id: string }[]
    const changes = Number(this.#sqlite.prepare('DELETE FROM runner_bot_sessions WHERE bot_id = ?').run(botId).changes)
    for (const row of rows) this.#botSessionIds.delete(row.session_id)
    return changes
  }
}
