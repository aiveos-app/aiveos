import crypto from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { BotSummary, RotateBotTokenRequest } from '@aiveos/protocol'
import {
  type BotRow,
  DEFAULT_EXTERNAL_MCP_TTL_MS,
  DEFAULT_ROTATE_GRACE_MS,
  DEFAULT_SESSION_TOKEN_TTL_MS,
  SESSION_SLIDING_WINDOW_MS,
  validateGraceMs,
  validateTokenTtlMs,
} from './botStoreSchema.js'
import { BotGrantError, hashBotSecret } from './grantStore.js'

const USAGE_TOUCH_INTERVAL_MS = 30_000

export interface VerifyMcpTokenContext {
  isStrictLoopback?: boolean
  authenticatedRunnerId?: string
  hostRunnerId?: string
  clientIp?: string
  now?: number
}

export type VerifyMcpTokenFailureReason =
  | 'invalid'
  | 'disabled'
  | 'external_disabled'
  | 'expired'
  | 'loopback_required'
  | 'runner_mismatch'

export type VerifyMcpTokenResult =
  | {
      ok: true
      bot: BotSummary
      kind: 'external' | 'session'
      runnerId?: string
      sessionId?: string
      expiresAt?: number
      usedGraceToken?: boolean
    }
  | {
      ok: false
      reason: VerifyMcpTokenFailureReason
    }

interface SessionTokenRow {
  token_hash: string
  bot_id: string
  session_id: string | null
  runner_id: string | null
  expires_at: number | null
  last_used_at: number | null
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

function sanitizeIp(ip: string | undefined): string | null {
  if (!ip) return null
  const trimmed = ip.trim().slice(0, 64)
  return trimmed || null
}

function touchBotUsage(sqlite: DatabaseSync, row: BotRow, now: number, clientIp?: string): void {
  const nextIp = sanitizeIp(clientIp)
  const ipChanged = Boolean(nextIp && nextIp !== row.mcp_last_ip)
  if (!ipChanged && row.mcp_last_used_at != null && now - row.mcp_last_used_at < USAGE_TOUCH_INTERVAL_MS) return
  sqlite
    .prepare('UPDATE bots SET mcp_last_used_at = ?, mcp_last_ip = COALESCE(?, mcp_last_ip) WHERE id = ?')
    .run(now, nextIp, row.id)
}

export function verifyMcpTokenDetailed(
  sqlite: DatabaseSync,
  loadSummary: (row: BotRow) => BotSummary,
  rawToken: unknown,
  ctx: VerifyMcpTokenContext = {},
): VerifyMcpTokenResult {
  if (typeof rawToken !== 'string' || rawToken.length < 32 || rawToken.length > 256) {
    return { ok: false, reason: 'invalid' }
  }
  const now = ctx.now ?? Date.now()
  const candidateHash = hashBotSecret(rawToken)

  // 1. Primary external token (`abm_...`)
  const primaryRow = sqlite.prepare('SELECT * FROM bots WHERE mcp_token_hash = ?').get(candidateHash) as unknown as
    | BotRow
    | undefined
  if (primaryRow && constantTimeHexEqual(primaryRow.mcp_token_hash, candidateHash)) {
    if (primaryRow.enabled !== 1) return { ok: false, reason: 'disabled' }
    if (primaryRow.external_mcp_enabled !== 1) return { ok: false, reason: 'external_disabled' }
    if (primaryRow.mcp_token_expires_at != null && primaryRow.mcp_token_expires_at <= now) {
      return { ok: false, reason: 'expired' }
    }
    // Once the client uses the newly rotated token, immediately retire the previous grace token.
    if (primaryRow.prev_mcp_token_hash) {
      sqlite
        .prepare('UPDATE bots SET prev_mcp_token_hash = NULL, prev_mcp_token_expires_at = NULL WHERE id = ?')
        .run(primaryRow.id)
      primaryRow.prev_mcp_token_hash = null
      primaryRow.prev_mcp_token_expires_at = null
    }
    touchBotUsage(sqlite, primaryRow, now, ctx.clientIp)
    return {
      ok: true,
      bot: loadSummary(primaryRow),
      kind: 'external',
      ...(primaryRow.mcp_token_expires_at != null ? { expiresAt: primaryRow.mcp_token_expires_at } : {}),
    }
  }

  // 2. Grace-period previous external token (during smooth rotation)
  const prevRow = sqlite.prepare('SELECT * FROM bots WHERE prev_mcp_token_hash = ?').get(candidateHash) as unknown as
    | BotRow
    | undefined
  if (prevRow?.prev_mcp_token_hash && constantTimeHexEqual(prevRow.prev_mcp_token_hash, candidateHash)) {
    if (prevRow.enabled !== 1) return { ok: false, reason: 'disabled' }
    if (prevRow.external_mcp_enabled !== 1) return { ok: false, reason: 'external_disabled' }
    if (prevRow.prev_mcp_token_expires_at == null || prevRow.prev_mcp_token_expires_at <= now) {
      return { ok: false, reason: 'expired' }
    }
    touchBotUsage(sqlite, prevRow, now, ctx.clientIp)
    return {
      ok: true,
      bot: loadSummary(prevRow),
      kind: 'external',
      expiresAt: prevRow.prev_mcp_token_expires_at,
      usedGraceToken: true,
    }
  }

  // 3. Built-in session token (`abs_...`): strictly bound to loopback or authenticated Runner relay
  const sessionToken = sqlite
    .prepare(
      'SELECT token_hash, bot_id, session_id, runner_id, expires_at, last_used_at FROM bot_session_tokens WHERE token_hash = ?',
    )
    .get(candidateHash) as unknown as SessionTokenRow | undefined
  if (!sessionToken || !constantTimeHexEqual(sessionToken.token_hash, candidateHash)) {
    return { ok: false, reason: 'invalid' }
  }
  const ownerRow = sqlite.prepare('SELECT * FROM bots WHERE id = ?').get(sessionToken.bot_id) as unknown as
    | BotRow
    | undefined
  if (ownerRow?.enabled !== 1) return { ok: false, reason: 'disabled' }

  if (ctx.authenticatedRunnerId) {
    if (sessionToken.runner_id && sessionToken.runner_id !== ctx.authenticatedRunnerId) {
      return { ok: false, reason: 'runner_mismatch' }
    }
  } else {
    if (!ctx.isStrictLoopback) return { ok: false, reason: 'loopback_required' }
    if (sessionToken.runner_id && ctx.hostRunnerId && sessionToken.runner_id !== ctx.hostRunnerId) {
      return { ok: false, reason: 'runner_mismatch' }
    }
  }

  if (sessionToken.expires_at != null && sessionToken.expires_at <= now) {
    return { ok: false, reason: 'expired' }
  }

  // Slide active session expiry forward while in active use (keeps idle tokens expiring after 2h).
  const currentExpiry = sessionToken.expires_at
  const shouldSlide =
    currentExpiry != null && currentExpiry - now < DEFAULT_SESSION_TOKEN_TTL_MS - SESSION_SLIDING_WINDOW_MS
  const nextExpiry = shouldSlide ? now + DEFAULT_SESSION_TOKEN_TTL_MS : currentExpiry
  if (shouldSlide || sessionToken.last_used_at == null || now - sessionToken.last_used_at >= USAGE_TOUCH_INTERVAL_MS) {
    sqlite
      .prepare('UPDATE bot_session_tokens SET last_used_at = ?, expires_at = ? WHERE token_hash = ?')
      .run(now, nextExpiry ?? null, sessionToken.token_hash)
  }

  return {
    ok: true,
    bot: loadSummary(ownerRow),
    kind: 'session',
    ...(sessionToken.runner_id ? { runnerId: sessionToken.runner_id } : {}),
    ...(sessionToken.session_id ? { sessionId: sessionToken.session_id } : {}),
    ...(nextExpiry != null ? { expiresAt: nextExpiry } : {}),
  }
}

export function rotateExternalToken(
  sqlite: DatabaseSync,
  getBot: (id: string) => BotSummary | undefined,
  id: string,
  opts: RotateBotTokenRequest = {},
  now = Date.now(),
): { bot: BotSummary; mcpToken: string; expiresAt: number; graceUntil?: number } | undefined {
  const existing = sqlite.prepare('SELECT * FROM bots WHERE id = ?').get(id) as unknown as BotRow | undefined
  if (!existing) return undefined
  const ttlMs = validateTokenTtlMs(opts.ttlMs, DEFAULT_EXTERNAL_MCP_TTL_MS)
  const graceMs = validateGraceMs(opts.graceMs, 0)
  const mcpToken = `abm_${crypto.randomBytes(32).toString('hex')}`
  const expiresAt = now + ttlMs

  // Preserve previous token during grace period only if it was actually active and non-expired.
  const previousStillUsable =
    existing.external_mcp_enabled === 1 &&
    (existing.mcp_token_expires_at == null || existing.mcp_token_expires_at > now)
  const graceUntil =
    graceMs > 0 && previousStillUsable
      ? Math.min(now + graceMs, existing.mcp_token_expires_at ?? now + graceMs)
      : undefined

  sqlite
    .prepare(
      `UPDATE bots SET
        external_mcp_enabled = 1,
        prev_mcp_token_hash = ?,
        prev_mcp_token_expires_at = ?,
        mcp_token_hash = ?,
        mcp_token_prefix = ?,
        mcp_token_expires_at = ?,
        updated_at = ?
       WHERE id = ?`,
    )
    .run(
      graceUntil ? existing.mcp_token_hash : null,
      graceUntil ?? null,
      hashBotSecret(mcpToken),
      mcpToken.slice(0, 12),
      expiresAt,
      now,
      id,
    )
  if (opts.revokeSessionTokens) {
    sqlite.prepare('DELETE FROM bot_session_tokens WHERE bot_id = ?').run(id)
  }
  const bot = getBot(id)
  if (!bot) return undefined
  return { bot, mcpToken, expiresAt, ...(graceUntil ? { graceUntil } : {}) }
}

export function revokeExternalToken(
  sqlite: DatabaseSync,
  getBot: (id: string) => BotSummary | undefined,
  id: string,
  opts: { revokeSessionTokens?: boolean } = {},
  now = Date.now(),
): { bot: BotSummary; revokedSessions: number } | undefined {
  const existing = sqlite.prepare('SELECT id FROM bots WHERE id = ?').get(id)
  if (!existing) return undefined
  // Replace the hash with an unexposed disabled secret so the old token can never be re-enabled.
  const disabledToken = `abm_${crypto.randomBytes(32).toString('hex')}`
  sqlite
    .prepare(
      `UPDATE bots SET
        external_mcp_enabled = 0,
        mcp_token_hash = ?,
        mcp_token_prefix = ?,
        mcp_token_expires_at = NULL,
        prev_mcp_token_hash = NULL,
        prev_mcp_token_expires_at = NULL,
        updated_at = ?
       WHERE id = ?`,
    )
    .run(hashBotSecret(disabledToken), disabledToken.slice(0, 12), now, id)
  let revokedSessions = 0
  if (opts.revokeSessionTokens) {
    const res = sqlite.prepare('DELETE FROM bot_session_tokens WHERE bot_id = ?').run(id)
    revokedSessions = Number(res.changes ?? 0)
  }
  const bot = getBot(id)
  if (!bot) return undefined
  return { bot, revokedSessions }
}

export function refreshExternalToken(
  sqlite: DatabaseSync,
  getBot: (id: string) => BotSummary | undefined,
  rawToken: unknown,
  opts: { ttlMs?: number; graceMs?: number; clientIp?: string; now?: number } = {},
):
  | { ok: true; bot: BotSummary; mcpToken: string; expiresAt: number; graceUntil?: number }
  | { ok: false; reason: VerifyMcpTokenFailureReason | 'reuse_detected' } {
  if (typeof rawToken !== 'string' || rawToken.length < 32 || rawToken.length > 256) {
    return { ok: false, reason: 'invalid' }
  }
  const now = opts.now ?? Date.now()
  const candidateHash = hashBotSecret(rawToken)

  // Reject refresh attempts using an already-superseded grace token and revoke the grace window.
  const reusedPrev = sqlite
    .prepare('SELECT id, prev_mcp_token_hash FROM bots WHERE prev_mcp_token_hash = ?')
    .get(candidateHash) as unknown as { id: string; prev_mcp_token_hash: string } | undefined
  if (reusedPrev && constantTimeHexEqual(reusedPrev.prev_mcp_token_hash, candidateHash)) {
    sqlite
      .prepare(
        'UPDATE bots SET prev_mcp_token_hash = NULL, prev_mcp_token_expires_at = NULL, updated_at = ? WHERE id = ?',
      )
      .run(now, reusedPrev.id)
    return { ok: false, reason: 'reuse_detected' }
  }

  const row = sqlite.prepare('SELECT * FROM bots WHERE mcp_token_hash = ?').get(candidateHash) as unknown as
    | BotRow
    | undefined
  if (!row || !constantTimeHexEqual(row.mcp_token_hash, candidateHash)) {
    return { ok: false, reason: 'invalid' }
  }
  if (row.enabled !== 1) return { ok: false, reason: 'disabled' }
  if (row.external_mcp_enabled !== 1) return { ok: false, reason: 'external_disabled' }
  if (row.mcp_token_expires_at != null && row.mcp_token_expires_at <= now) {
    return { ok: false, reason: 'expired' }
  }

  const rotated = rotateExternalToken(
    sqlite,
    getBot,
    row.id,
    {
      ttlMs: opts.ttlMs ?? DEFAULT_EXTERNAL_MCP_TTL_MS,
      graceMs: opts.graceMs ?? DEFAULT_ROTATE_GRACE_MS,
    },
    now,
  )
  if (!rotated) return { ok: false, reason: 'invalid' }
  if (opts.clientIp) {
    sqlite
      .prepare('UPDATE bots SET mcp_last_used_at = ?, mcp_last_ip = COALESCE(?, mcp_last_ip) WHERE id = ?')
      .run(now, sanitizeIp(opts.clientIp), row.id)
  }
  return { ok: true, ...rotated }
}

export function issueSessionTokenRow(
  sqlite: DatabaseSync,
  botId: string,
  runnerId?: string,
  ttlMs = DEFAULT_SESSION_TOKEN_TTL_MS,
  now = Date.now(),
): { token: string; expiresAt: number } {
  const exists = sqlite.prepare('SELECT id FROM bots WHERE id = ?').get(botId)
  if (!exists) throw new BotGrantError('bot_not_found', 404)
  const token = `abs_${crypto.randomBytes(32).toString('hex')}`
  const expiresAt = now + ttlMs
  sqlite
    .prepare(
      `INSERT INTO bot_session_tokens (token_hash, bot_id, session_id, runner_id, expires_at, last_used_at, created_at)
       VALUES (?, ?, NULL, ?, ?, NULL, ?)`,
    )
    .run(hashBotSecret(token), botId, runnerId ?? null, expiresAt, now)
  return { token, expiresAt }
}

export function refreshSessionTokenRow(
  sqlite: DatabaseSync,
  rawToken: unknown,
  ctx: {
    isStrictLoopback?: boolean
    authenticatedRunnerId?: string
    hostRunnerId?: string
    ttlMs?: number
    now?: number
  },
):
  | { ok: true; token: string; expiresAt: number; botId: string; sessionId?: string }
  | { ok: false; reason: VerifyMcpTokenFailureReason } {
  if (typeof rawToken !== 'string' || rawToken.length < 32 || rawToken.length > 256) {
    return { ok: false, reason: 'invalid' }
  }
  const now = ctx.now ?? Date.now()
  const candidateHash = hashBotSecret(rawToken)
  const row = sqlite
    .prepare(
      'SELECT token_hash, bot_id, session_id, runner_id, expires_at, last_used_at FROM bot_session_tokens WHERE token_hash = ?',
    )
    .get(candidateHash) as unknown as SessionTokenRow | undefined
  if (!row || !constantTimeHexEqual(row.token_hash, candidateHash)) {
    return { ok: false, reason: 'invalid' }
  }
  const bot = sqlite.prepare('SELECT id, enabled FROM bots WHERE id = ?').get(row.bot_id) as unknown as
    | { id: string; enabled: number }
    | undefined
  if (bot?.enabled !== 1) return { ok: false, reason: 'disabled' }

  if (ctx.authenticatedRunnerId) {
    if (row.runner_id && row.runner_id !== ctx.authenticatedRunnerId) {
      return { ok: false, reason: 'runner_mismatch' }
    }
  } else {
    if (!ctx.isStrictLoopback) return { ok: false, reason: 'loopback_required' }
    if (row.runner_id && ctx.hostRunnerId && row.runner_id !== ctx.hostRunnerId) {
      return { ok: false, reason: 'runner_mismatch' }
    }
  }

  const nextToken = `abs_${crypto.randomBytes(32).toString('hex')}`
  const expiresAt = now + (ctx.ttlMs ?? DEFAULT_SESSION_TOKEN_TTL_MS)
  sqlite
    .prepare('UPDATE bot_session_tokens SET token_hash = ?, expires_at = ?, last_used_at = ? WHERE token_hash = ?')
    .run(hashBotSecret(nextToken), expiresAt, now, row.token_hash)

  return {
    ok: true,
    token: nextToken,
    expiresAt,
    botId: row.bot_id,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
  }
}

export function isSessionTokenExpiring(sqlite: DatabaseSync, rawToken: string, now = Date.now()): boolean {
  if (rawToken.length < 32 || rawToken.length > 256) return false
  const row = sqlite
    .prepare('SELECT expires_at FROM bot_session_tokens WHERE token_hash = ?')
    .get(hashBotSecret(rawToken)) as unknown as { expires_at: number | null } | undefined
  if (!row || row.expires_at == null) return false
  return row.expires_at - now <= SESSION_SLIDING_WINDOW_MS
}
