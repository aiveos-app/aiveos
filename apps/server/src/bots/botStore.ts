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
  RotateBotTokenRequest,
  UpdateBotRequest,
} from '@aiveos/protocol'
import { BotGrantError, hashBotSecret, normalizeProjectPath } from './grantStore.js'
import {
  DEFAULT_EXTERNAL_MCP_TTL_MS,
  DEFAULT_SESSION_TOKEN_TTL_MS,
  initBotStoreSchema,
  mapTarget,
  VALID_ACTIONS,
  VALID_ID,
  validateBotName,
  validateDescription,
  validateIcon,
  validateTokenTtlMs,
  type BotChatRow,
  type BotRow,
  type StoredBotTarget,
  type TargetRow,
} from './botStoreSchema.js'
import {
  isSessionTokenExpiring,
  issueSessionTokenRow,
  refreshExternalToken,
  refreshSessionTokenRow,
  revokeExternalToken,
  rotateExternalToken,
  verifyMcpTokenDetailed,
  type VerifyMcpTokenContext,
  type VerifyMcpTokenResult,
} from './botTokens.js'

export type { StoredBotTarget, VerifyMcpTokenContext, VerifyMcpTokenResult }

export class BotStore {
  #sqlite: DatabaseSync

  constructor(
    private readonly hostMode: BotHostMode,
    private readonly hostRunnerId?: string,
    stateDir?: string,
  ) {
    if (stateDir) mkdirSync(stateDir, { recursive: true })
    this.#sqlite = new DatabaseSync(stateDir ? join(stateDir, 'bots.sqlite') : ':memory:')
    initBotStoreSchema(this.#sqlite)
  }

  close(): void {
    this.#sqlite.close()
  }

  #formatSummary(row: BotRow, targets: BotTargetBinding[]): BotSummary {
    const now = Date.now()
    const graceActive =
      row.prev_mcp_token_hash != null && row.prev_mcp_token_expires_at != null && row.prev_mcp_token_expires_at > now
    return {
      id: row.id,
      name: row.name,
      ...(row.description ? { description: row.description } : {}),
      ...(row.icon ? { icon: row.icon } : {}),
      enabled: row.enabled === 1,
      externalMcpEnabled: row.external_mcp_enabled === 1,
      hostMode: row.host_mode,
      ...(row.host_runner_id ? { hostRunnerId: row.host_runner_id } : {}),
      mcpTokenPrefix: row.mcp_token_prefix,
      ...(row.mcp_token_expires_at != null ? { mcpTokenExpiresAt: row.mcp_token_expires_at } : {}),
      ...(graceActive && row.prev_mcp_token_expires_at != null
        ? { mcpTokenGraceUntil: row.prev_mcp_token_expires_at }
        : {}),
      ...(row.mcp_last_used_at != null ? { mcpLastUsedAt: row.mcp_last_used_at } : {}),
      ...(row.mcp_last_ip ? { mcpLastIp: row.mcp_last_ip } : {}),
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
    const externalMcpEnabled = input?.externalMcpEnabled === true
    const ttlMs = validateTokenTtlMs(input?.mcpTokenTtlMs, DEFAULT_EXTERNAL_MCP_TTL_MS)
    const id = `bot_${crypto.randomBytes(8).toString('hex')}`
    const mcpToken = `abm_${crypto.randomBytes(32).toString('hex')}`
    const now = Date.now()
    const expiresAt = externalMcpEnabled ? now + ttlMs : null
    this.#sqlite
      .prepare(
        `INSERT INTO bots (
          id, name, description, icon, enabled, external_mcp_enabled, host_mode, host_runner_id,
          mcp_token_hash, mcp_token_prefix, mcp_token_expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        name,
        description ?? null,
        icon ?? null,
        enabled ? 1 : 0,
        externalMcpEnabled ? 1 : 0,
        this.hostMode,
        this.hostRunnerId ?? null,
        hashBotSecret(mcpToken),
        mcpToken.slice(0, 12),
        expiresAt,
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
    const externalMcpEnabled =
      patch.externalMcpEnabled !== undefined ? Boolean(patch.externalMcpEnabled) : existing.external_mcp_enabled === 1
    const now = Date.now()
    // Enabling external access on a Bot whose token has no expiry assigns the default TTL.
    const nextExpiresAt = externalMcpEnabled
      ? (existing.mcp_token_expires_at ?? now + DEFAULT_EXTERNAL_MCP_TTL_MS)
      : existing.mcp_token_expires_at
    this.#sqlite
      .prepare(
        `UPDATE bots SET
          name = ?, description = ?, icon = ?, enabled = ?, external_mcp_enabled = ?,
          mcp_token_expires_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        name,
        description ?? null,
        icon ?? null,
        enabled ? 1 : 0,
        externalMcpEnabled ? 1 : 0,
        nextExpiresAt ?? null,
        now,
        id,
      )
    return this.getBot(id)
  }

  rotateToken(
    id: string,
    opts?: RotateBotTokenRequest,
  ): { bot: BotSummary; mcpToken: string; expiresAt: number; graceUntil?: number } | undefined {
    return rotateExternalToken(this.#sqlite, (botId) => this.getBot(botId), id, opts)
  }

  revokeToken(
    id: string,
    opts?: { revokeSessionTokens?: boolean },
  ): { bot: BotSummary; revokedSessions: number } | undefined {
    return revokeExternalToken(this.#sqlite, (botId) => this.getBot(botId), id, opts)
  }

  refreshExternalToken(
    rawToken: unknown,
    opts?: { ttlMs?: number; graceMs?: number; clientIp?: string; now?: number },
  ) {
    return refreshExternalToken(this.#sqlite, (botId) => this.getBot(botId), rawToken, opts)
  }

  deleteBot(id: string): StoredBotTarget[] | undefined {
    const existing = this.getBot(id)
    if (!existing) return undefined
    const targets = this.listStoredTargets(id)
    this.#sqlite.prepare('DELETE FROM bots WHERE id = ?').run(id)
    return targets
  }

  verifyMcpTokenDetailed(rawToken: unknown, ctx?: VerifyMcpTokenContext): VerifyMcpTokenResult {
    return verifyMcpTokenDetailed(this.#sqlite, (row) => this.#summary(row), rawToken, {
      hostRunnerId: this.hostRunnerId,
      ...ctx,
    })
  }

  verifyMcpToken(rawToken: unknown, ctx?: VerifyMcpTokenContext): BotSummary | undefined {
    const res = this.verifyMcpTokenDetailed(rawToken, ctx)
    return res.ok ? res.bot : undefined
  }

  issueSessionToken(botId: string, runnerId?: string, ttlMs = DEFAULT_SESSION_TOKEN_TTL_MS): string {
    return issueSessionTokenRow(this.#sqlite, botId, runnerId, ttlMs).token
  }

  refreshSessionToken(
    rawToken: unknown,
    ctx: { isStrictLoopback?: boolean; authenticatedRunnerId?: string; ttlMs?: number; now?: number },
  ) {
    return refreshSessionTokenRow(this.#sqlite, rawToken, { hostRunnerId: this.hostRunnerId, ...ctx })
  }

  isSessionTokenExpiring(rawToken: string, now?: number): boolean {
    return isSessionTokenExpiring(this.#sqlite, rawToken, now)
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

  findTargetForProject(
    botId: string,
    targetRunnerId: string,
    action: BotAction,
    cwd?: string,
  ): StoredBotTarget | undefined {
    const now = Date.now()
    const normalizedCwd = cwd ? normalizeProjectPath(cwd) : undefined
    return this.listStoredTargets(botId).find((target) => {
      if (target.targetRunnerId !== targetRunnerId) return false
      if (!target.actions.includes(action)) return false
      if (!target.scope.projects?.length) return false
      if (target.expiresAt && target.expiresAt <= now) return false
      if (!normalizedCwd) return true
      return target.scope.projects.some((allowed) => normalizeProjectPath(allowed) === normalizedCwd)
    })
  }
}
