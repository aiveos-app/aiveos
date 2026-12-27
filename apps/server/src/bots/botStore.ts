import crypto from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  BotAction,
  BotGrantScope,
  BotHostMode,
  BotSessionRecord,
  BotSummary,
  BotTargetBinding,
  CreateBotRequest,
  UpdateBotRequest,
} from '@aiveos/protocol'
import { BotGrantError, hashBotSecret } from './grantStore.js'

const VALID_ACTIONS = new Set<BotAction>(['observe', 'read', 'send', 'create'])
const VALID_ID = /^[a-zA-Z0-9_-]{1,128}$/

export interface StoredBotTarget extends BotTargetBinding {
  botId: string
  grantToken: string
}

interface BotRow {
  id: string
  name: string
  description: string | null
  icon: string | null
  enabled: number
  host_mode: BotHostMode
  host_runner_id: string | null
  mcp_token_hash: string
  mcp_token_prefix: string
  created_at: number
  updated_at: number
}

interface TargetRow {
  grant_id: string
  bot_id: string
  target_runner_id: string
  target_runner_name: string | null
  grant_token: string
  scope_json: string
  actions_json: string
  expires_at: number | null
  created_at: number
  updated_at: number
}

interface BotChatRow {
  session_id: string
  bot_id: string
  runner_id: string
  provider: string
  title: string
  cwd: string
  created_at: number
  updated_at: number
}

function validateBotName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
    throw new BotGrantError('invalid_bot_name')
  }
  return name.trim()
}

function validateDescription(description: unknown): string | undefined {
  if (description === undefined || description === null || description === '') return undefined
  if (typeof description !== 'string' || description.length > 500) {
    throw new BotGrantError('invalid_bot_description')
  }
  return description.trim()
}

function validateIcon(icon: unknown): string | undefined {
  if (icon === undefined || icon === null || icon === '') return undefined
  if (typeof icon !== 'string') throw new BotGrantError('invalid_bot_icon')
  const trimmed = icon.trim()
  if (!trimmed) return undefined
  if (trimmed.length > 32) throw new BotGrantError('invalid_bot_icon')
  return trimmed
}

function mapTarget(row: TargetRow): BotTargetBinding {
  return {
    grantId: row.grant_id,
    targetRunnerId: row.target_runner_id,
    ...(row.target_runner_name ? { targetRunnerName: row.target_runner_name } : {}),
    scope: JSON.parse(row.scope_json) as BotGrantScope,
    actions: JSON.parse(row.actions_json) as BotAction[],
    ...(row.expires_at != null ? { expiresAt: row.expires_at } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class BotStore {
  #sqlite: DatabaseSync

  constructor(
    private readonly hostMode: BotHostMode,
    private readonly hostRunnerId?: string,
    stateDir?: string,
  ) {
    if (stateDir) mkdirSync(stateDir, { recursive: true })
    this.#sqlite = new DatabaseSync(stateDir ? join(stateDir, 'bots.sqlite') : ':memory:')
    this.#sqlite.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        icon TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        host_mode TEXT NOT NULL,
        host_runner_id TEXT,
        mcp_token_hash TEXT NOT NULL UNIQUE,
        mcp_token_prefix TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_targets (
        grant_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        target_runner_id TEXT NOT NULL,
        target_runner_name TEXT,
        grant_token TEXT NOT NULL,
        scope_json TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_targets_bot_id ON bot_targets(bot_id);
      CREATE TABLE IF NOT EXISTS bot_session_tokens (
        token_hash TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        session_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_session_tokens_bot_id ON bot_session_tokens(bot_id);
      CREATE TABLE IF NOT EXISTS bot_chats (
        session_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        runner_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        title TEXT NOT NULL,
        cwd TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_chats_bot_id ON bot_chats(bot_id);
    `)
    const columns = this.#sqlite.prepare('PRAGMA table_info(bots)').all() as unknown as { name: string }[]
    if (!columns.some((c) => c.name === 'icon')) {
      this.#sqlite.exec('ALTER TABLE bots ADD COLUMN icon TEXT')
    }
  }

  close(): void {
    this.#sqlite.close()
  }

  #formatSummary(row: BotRow, targets: BotTargetBinding[]): BotSummary {
    return {
      id: row.id,
      name: row.name,
      ...(row.description ? { description: row.description } : {}),
      ...(row.icon ? { icon: row.icon } : {}),
      enabled: row.enabled === 1,
      hostMode: row.host_mode,
      ...(row.host_runner_id ? { hostRunnerId: row.host_runner_id } : {}),
      mcpTokenPrefix: row.mcp_token_prefix,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      targets,
    }
  }

  #summary(row: BotRow): BotSummary {
    const targets = (
      this.#sqlite
        .prepare('SELECT * FROM bot_targets WHERE bot_id = ? ORDER BY updated_at DESC')
        .all(row.id) as unknown as TargetRow[]
    ).map(mapTarget)
    return this.#formatSummary(row, targets)
  }

  listBots(): BotSummary[] {
    const rows = this.#sqlite.prepare('SELECT * FROM bots ORDER BY updated_at DESC').all() as unknown as BotRow[]
    if (!rows.length) return []
    const targetRows = this.#sqlite
      .prepare('SELECT * FROM bot_targets ORDER BY updated_at DESC')
      .all() as unknown as TargetRow[]
    const targetsByBot = new Map<string, BotTargetBinding[]>()
    for (const row of targetRows) {
      const mapped = mapTarget(row)
      const list = targetsByBot.get(row.bot_id)
      if (list) list.push(mapped)
      else targetsByBot.set(row.bot_id, [mapped])
    }
    return rows.map((row) => this.#formatSummary(row, targetsByBot.get(row.id) ?? []))
  }

  getBot(id: string): BotSummary | undefined {
    const row = this.#sqlite.prepare('SELECT * FROM bots WHERE id = ?').get(id) as unknown as BotRow | undefined
    return row ? this.#summary(row) : undefined
  }

  createBot(input: Partial<CreateBotRequest>): { bot: BotSummary; mcpToken: string } {
    const name = validateBotName(input?.name)
    const description = validateDescription(input?.description)
    const icon = validateIcon(input?.icon)
    const enabled = input?.enabled !== false
    const id = `bot_${crypto.randomBytes(8).toString('hex')}`
    const mcpToken = `abm_${crypto.randomBytes(32).toString('hex')}`
    const now = Date.now()
    this.#sqlite
      .prepare(
        `INSERT INTO bots (
          id, name, description, icon, enabled, host_mode, host_runner_id,
          mcp_token_hash, mcp_token_prefix, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        name,
        description ?? null,
        icon ?? null,
        enabled ? 1 : 0,
        this.hostMode,
        this.hostRunnerId ?? null,
        hashBotSecret(mcpToken),
        mcpToken.slice(0, 12),
        now,
        now,
      )
    const bot = this.getBot(id)
    if (!bot) throw new Error('bot_insert_failed')
    return { bot, mcpToken }
  }

  updateBot(id: string, patch: Partial<UpdateBotRequest>): BotSummary | undefined {
    const existing = this.#sqlite.prepare('SELECT * FROM bots WHERE id = ?').get(id) as unknown as BotRow | undefined
    if (!existing) return undefined
    const name = patch.name !== undefined ? validateBotName(patch.name) : existing.name
    const description =
      patch.description !== undefined ? validateDescription(patch.description) : (existing.description ?? undefined)
    const icon = patch.icon !== undefined ? validateIcon(patch.icon) : (existing.icon ?? undefined)
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled === 1
    this.#sqlite
      .prepare('UPDATE bots SET name = ?, description = ?, icon = ?, enabled = ?, updated_at = ? WHERE id = ?')
      .run(name, description ?? null, icon ?? null, enabled ? 1 : 0, Date.now(), id)
    return this.getBot(id)
  }

  rotateToken(id: string): { bot: BotSummary; mcpToken: string } | undefined {
    const existing = this.#sqlite.prepare('SELECT id FROM bots WHERE id = ?').get(id)
    if (!existing) return undefined
    const mcpToken = `abm_${crypto.randomBytes(32).toString('hex')}`
    this.#sqlite
      .prepare('UPDATE bots SET mcp_token_hash = ?, mcp_token_prefix = ?, updated_at = ? WHERE id = ?')
      .run(hashBotSecret(mcpToken), mcpToken.slice(0, 12), Date.now(), id)
    const bot = this.getBot(id)
    if (!bot) return undefined
    return { bot, mcpToken }
  }

  deleteBot(id: string): StoredBotTarget[] | undefined {
    const existing = this.getBot(id)
    if (!existing) return undefined
    const targets = this.listStoredTargets(id)
    this.#sqlite.prepare('DELETE FROM bots WHERE id = ?').run(id)
    return targets
  }

  verifyMcpToken(rawToken: unknown): BotSummary | undefined {
    if (typeof rawToken !== 'string' || rawToken.length < 32 || rawToken.length > 256) return undefined
    const candidateHash = hashBotSecret(rawToken)
    let row = this.#sqlite.prepare('SELECT * FROM bots WHERE mcp_token_hash = ?').get(candidateHash) as unknown as
      | BotRow
      | undefined
    if (row) {
      const expected = Buffer.from(row.mcp_token_hash, 'hex')
      const supplied = Buffer.from(candidateHash, 'hex')
      if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return undefined
    } else {
      const sessionToken = this.#sqlite
        .prepare('SELECT bot_id, token_hash FROM bot_session_tokens WHERE token_hash = ?')
        .get(candidateHash) as { bot_id: string; token_hash: string } | undefined
      if (!sessionToken) return undefined
      const expected = Buffer.from(sessionToken.token_hash, 'hex')
      const supplied = Buffer.from(candidateHash, 'hex')
      if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return undefined
      row = this.#sqlite.prepare('SELECT * FROM bots WHERE id = ?').get(sessionToken.bot_id) as unknown as
        | BotRow
        | undefined
    }
    if (row?.enabled !== 1) return undefined
    return this.#summary(row)
  }

  issueSessionToken(botId: string): string {
    if (!this.getBot(botId)) throw new BotGrantError('bot_not_found', 404)
    const token = `abs_${crypto.randomBytes(32).toString('hex')}`
    this.#sqlite
      .prepare('INSERT INTO bot_session_tokens (token_hash, bot_id, session_id, created_at) VALUES (?, ?, NULL, ?)')
      .run(hashBotSecret(token), botId, Date.now())
    return token
  }

  bindSessionToken(rawToken: string, sessionId: string): void {
    this.#sqlite
      .prepare('UPDATE bot_session_tokens SET session_id = ? WHERE token_hash = ?')
      .run(sessionId, hashBotSecret(rawToken))
  }

  revokeSessionToken(rawToken: string): void {
    this.#sqlite.prepare('DELETE FROM bot_session_tokens WHERE token_hash = ?').run(hashBotSecret(rawToken))
  }

  recordBotChat(input: {
    sessionId: string
    botId: string
    runnerId: string
    provider: string
    title: string
    cwd: string
  }): BotSessionRecord {
    const bot = this.getBot(input.botId)
    if (!bot) throw new BotGrantError('bot_not_found', 404)
    const now = Date.now()
    this.#sqlite
      .prepare(
        `INSERT INTO bot_chats (session_id, bot_id, runner_id, provider, title, cwd, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           title = excluded.title,
           updated_at = excluded.updated_at`,
      )
      .run(input.sessionId, input.botId, input.runnerId, input.provider, input.title, input.cwd, now, now)
    return {
      sessionId: input.sessionId,
      botId: input.botId,
      botName: bot.name,
      runnerId: input.runnerId,
      provider: input.provider,
      title: input.title,
      cwd: input.cwd,
      createdAt: now,
      updatedAt: now,
    }
  }

  listBotChats(botId?: string): BotSessionRecord[] {
    const nameRows = (botId
      ? this.#sqlite.prepare('SELECT id, name FROM bots WHERE id = ?').all(botId)
      : this.#sqlite.prepare('SELECT id, name FROM bots').all()) as unknown as { id: string; name: string }[]
    const botsById = new Map(nameRows.map((b) => [b.id, b.name]))
    const rows = (botId
      ? this.#sqlite.prepare('SELECT * FROM bot_chats WHERE bot_id = ? ORDER BY updated_at DESC').all(botId)
      : this.#sqlite.prepare('SELECT * FROM bot_chats ORDER BY updated_at DESC').all()) as unknown as BotChatRow[]
    return rows.map((row) => ({
      sessionId: row.session_id,
      botId: row.bot_id,
      botName: botsById.get(row.bot_id) ?? row.bot_id,
      runnerId: row.runner_id,
      provider: row.provider,
      title: row.title,
      cwd: row.cwd,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  removeBotChat(botId: string, sessionId: string): boolean {
    this.#sqlite.prepare('DELETE FROM bot_session_tokens WHERE bot_id = ? AND session_id = ?').run(botId, sessionId)
    return (
      this.#sqlite.prepare('DELETE FROM bot_chats WHERE bot_id = ? AND session_id = ?').run(botId, sessionId).changes >
      0
    )
  }

  upsertTarget(input: {
    botId: string
    grantId: string
    targetRunnerId: string
    targetRunnerName?: string
    grantToken: string
    scope: BotGrantScope
    actions: BotAction[]
    expiresAt?: number
  }): BotTargetBinding {
    if (!VALID_ID.test(input.botId) || !VALID_ID.test(input.grantId) || !VALID_ID.test(input.targetRunnerId)) {
      throw new BotGrantError('invalid_target_binding')
    }
    if (!this.getBot(input.botId)) throw new BotGrantError('bot_not_found', 404)
    if (!input.grantToken || input.grantToken.length < 32) throw new BotGrantError('invalid_grant_token')
    const actions = [...new Set(input.actions)].filter((a) => VALID_ACTIONS.has(a))
    if (!actions.length) throw new BotGrantError('invalid_grant_actions')
    const now = Date.now()
    const existing = this.#sqlite.prepare('SELECT created_at FROM bot_targets WHERE grant_id = ?').get(input.grantId) as
      | { created_at: number }
      | undefined
    this.#sqlite
      .prepare(
        `INSERT INTO bot_targets (
          grant_id, bot_id, target_runner_id, target_runner_name, grant_token,
          scope_json, actions_json, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(grant_id) DO UPDATE SET
          target_runner_id = excluded.target_runner_id,
          target_runner_name = excluded.target_runner_name,
          grant_token = excluded.grant_token,
          scope_json = excluded.scope_json,
          actions_json = excluded.actions_json,
          expires_at = excluded.expires_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.grantId,
        input.botId,
        input.targetRunnerId,
        input.targetRunnerName ?? null,
        input.grantToken,
        JSON.stringify(input.scope),
        JSON.stringify(actions),
        input.expiresAt ?? null,
        existing?.created_at ?? now,
        now,
      )
    this.#sqlite.prepare('UPDATE bots SET updated_at = ? WHERE id = ?').run(now, input.botId)
    const row = this.#sqlite
      .prepare('SELECT * FROM bot_targets WHERE grant_id = ?')
      .get(input.grantId) as unknown as TargetRow
    return mapTarget(row)
  }

  removeTarget(botId: string, grantId: string): StoredBotTarget | undefined {
    const row = this.#sqlite
      .prepare('SELECT * FROM bot_targets WHERE bot_id = ? AND grant_id = ?')
      .get(botId, grantId) as unknown as TargetRow | undefined
    if (!row) return undefined
    this.#sqlite.prepare('DELETE FROM bot_targets WHERE grant_id = ?').run(grantId)
    this.#sqlite.prepare('UPDATE bots SET updated_at = ? WHERE id = ?').run(Date.now(), botId)
    return { ...mapTarget(row), botId: row.bot_id, grantToken: row.grant_token }
  }

  addSessionToTarget(grantId: string, sessionId: string): void {
    const row = this.#sqlite.prepare('SELECT scope_json FROM bot_targets WHERE grant_id = ?').get(grantId) as
      | { scope_json: string }
      | undefined
    if (!row) return
    const scope = JSON.parse(row.scope_json) as BotGrantScope
    if (scope.sessions.includes(sessionId)) return
    scope.sessions.push(sessionId)
    this.#sqlite
      .prepare('UPDATE bot_targets SET scope_json = ?, updated_at = ? WHERE grant_id = ?')
      .run(JSON.stringify(scope), Date.now(), grantId)
  }

  listStoredTargets(botId?: string): StoredBotTarget[] {
    const rows = (botId
      ? this.#sqlite.prepare('SELECT * FROM bot_targets WHERE bot_id = ? ORDER BY updated_at DESC').all(botId)
      : this.#sqlite.prepare('SELECT * FROM bot_targets ORDER BY updated_at DESC').all()) as unknown as TargetRow[]
    return rows.map((row) => ({
      ...mapTarget(row),
      botId: row.bot_id,
      grantToken: row.grant_token,
    }))
  }

  findTargetForSession(
    botId: string,
    targetRunnerId: string,
    sessionId: string,
    action: BotAction,
  ): StoredBotTarget | undefined {
    const now = Date.now()
    return this.listStoredTargets(botId).find(
      (target) =>
        target.targetRunnerId === targetRunnerId &&
        target.actions.includes(action) &&
        target.scope.sessions.includes(sessionId) &&
        (!target.expiresAt || target.expiresAt > now),
    )
  }

  findTargetForProject(botId: string, targetRunnerId: string, action: BotAction): StoredBotTarget | undefined {
    const now = Date.now()
    return this.listStoredTargets(botId).find(
      (target) =>
        target.targetRunnerId === targetRunnerId &&
        target.actions.includes(action) &&
        Boolean(target.scope.projects?.length) &&
        (!target.expiresAt || target.expiresAt > now),
    )
  }
}
