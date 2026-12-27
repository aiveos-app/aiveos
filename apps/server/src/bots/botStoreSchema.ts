import type { DatabaseSync } from 'node:sqlite'
import type { BotAction, BotGrantScope, BotHostMode, BotTargetBinding } from '@aiveos/protocol'
import { BotGrantError } from './grantStore.js'

export const VALID_ACTIONS = new Set<BotAction>(['observe', 'read', 'send', 'create'])
export const VALID_ID = /^[a-zA-Z0-9_-]{1,128}$/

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
  host_mode: BotHostMode
  host_runner_id: string | null
  mcp_token_hash: string
  mcp_token_prefix: string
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
  const columns = sqlite.prepare('PRAGMA table_info(bots)').all() as unknown as { name: string }[]
  if (!columns.some((c) => c.name === 'icon')) {
    sqlite.exec('ALTER TABLE bots ADD COLUMN icon TEXT')
  }
}
