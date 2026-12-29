import type { DatabaseSync } from 'node:sqlite'
import type { BotAction, BotGrantScope, BotHostMode, BotTargetBinding } from '@aiveos/protocol'
import { BotGrantError } from './grantStore.js'

export const VALID_ACTIONS = new Set<BotAction>(['observe', 'read', 'send', 'create'])
export const VALID_ID = /^[a-zA-Z0-9_-]{1,128}$/
export const MIN_EXTERNAL_MCP_TTL_MS = 5 * 60_000
export const MAX_EXTERNAL_MCP_TTL_MS = 365 * 24 * 3600_000
export const DEFAULT_EXTERNAL_MCP_TTL_MS = 7 * 24 * 3600_000
export const DEFAULT_ROTATE_GRACE_MS = 10 * 60_000
export const MAX_ROTATE_GRACE_MS = 24 * 3600_000
export const DEFAULT_SESSION_TOKEN_TTL_MS = 2 * 3600_000
export const SESSION_SLIDING_WINDOW_MS = 30 * 60_000

export interface StoredBotTarget extends BotTargetBinding {
  botId: string
  grantToken: string
}

export interface BotRow {
  id: string
  name: string
  description: string | null
  icon: string | null
  enabled: number
  external_mcp_enabled: number
  host_mode: BotHostMode
  host_runner_id: string | null
  mcp_token_hash: string
  mcp_token_prefix: string
  mcp_token_expires_at: number | null
  prev_mcp_token_hash: string | null
  prev_mcp_token_expires_at: number | null
  mcp_last_used_at: number | null
  mcp_last_ip: string | null
  created_at: number
  updated_at: number
}

export interface TargetRow {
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

export interface BotChatRow {
  session_id: string
  bot_id: string
  runner_id: string
  provider: string
  title: string
  cwd: string
  created_at: number
  updated_at: number
}

export function validateBotName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
    throw new BotGrantError('invalid_bot_name')
  }
  return name.trim()
}

export function validateDescription(description: unknown): string | undefined {
  if (description === undefined || description === null || description === '') return undefined
  if (typeof description !== 'string' || description.length > 500) {
    throw new BotGrantError('invalid_bot_description')
  }
  return description.trim()
}

export function validateIcon(icon: unknown): string | undefined {
  if (icon === undefined || icon === null || icon === '') return undefined
  if (typeof icon !== 'string') throw new BotGrantError('invalid_bot_icon')
  const trimmed = icon.trim()
  if (!trimmed) return undefined
  if (trimmed.length > 32) throw new BotGrantError('invalid_bot_icon')
  return trimmed
}

export function validateTokenTtlMs(ttlMs: unknown, fallback = DEFAULT_EXTERNAL_MCP_TTL_MS): number {
  if (ttlMs === undefined || ttlMs === null) return fallback
  if (
    typeof ttlMs !== 'number' ||
    !Number.isSafeInteger(ttlMs) ||
    ttlMs < MIN_EXTERNAL_MCP_TTL_MS ||
    ttlMs > MAX_EXTERNAL_MCP_TTL_MS
  ) {
    throw new BotGrantError('invalid_token_ttl')
  }
  return ttlMs
}

export function validateGraceMs(graceMs: unknown, fallback = DEFAULT_ROTATE_GRACE_MS): number {
  if (graceMs === undefined || graceMs === null) return fallback
  if (typeof graceMs !== 'number' || !Number.isSafeInteger(graceMs) || graceMs < 0 || graceMs > MAX_ROTATE_GRACE_MS) {
    throw new BotGrantError('invalid_token_grace')
  }
  return graceMs
}

export function mapTarget(row: TargetRow): BotTargetBinding {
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

export function initBotStoreSchema(sqlite: DatabaseSync): void {
  sqlite.exec(`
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
      external_mcp_enabled INTEGER NOT NULL DEFAULT 0,
      host_mode TEXT NOT NULL,
      host_runner_id TEXT,
      mcp_token_hash TEXT NOT NULL UNIQUE,
      mcp_token_prefix TEXT NOT NULL,
      mcp_token_expires_at INTEGER,
      prev_mcp_token_hash TEXT,
      prev_mcp_token_expires_at INTEGER,
      mcp_last_used_at INTEGER,
      mcp_last_ip TEXT,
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
      runner_id TEXT,
      expires_at INTEGER,
      last_used_at INTEGER,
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
  const botCols = new Set(
    (sqlite.prepare('PRAGMA table_info(bots)').all() as unknown as { name: string }[]).map((c) => c.name),
  )
  const addBotCol = (name: string, ddl: string) => {
    if (!botCols.has(name)) sqlite.exec(`ALTER TABLE bots ADD COLUMN ${name} ${ddl}`)
  }
  addBotCol('icon', 'TEXT')
  addBotCol('external_mcp_enabled', 'INTEGER NOT NULL DEFAULT 0')
  addBotCol('mcp_token_expires_at', 'INTEGER')
  addBotCol('prev_mcp_token_hash', 'TEXT')
  addBotCol('prev_mcp_token_expires_at', 'INTEGER')
  addBotCol('mcp_last_used_at', 'INTEGER')
  addBotCol('mcp_last_ip', 'TEXT')

  const sessionTokenCols = new Set(
    (sqlite.prepare('PRAGMA table_info(bot_session_tokens)').all() as unknown as { name: string }[]).map((c) => c.name),
  )
  if (!sessionTokenCols.has('runner_id')) sqlite.exec('ALTER TABLE bot_session_tokens ADD COLUMN runner_id TEXT')
  if (!sessionTokenCols.has('expires_at')) sqlite.exec('ALTER TABLE bot_session_tokens ADD COLUMN expires_at INTEGER')
  if (!sessionTokenCols.has('last_used_at')) {
    sqlite.exec('ALTER TABLE bot_session_tokens ADD COLUMN last_used_at INTEGER')
  }
}
