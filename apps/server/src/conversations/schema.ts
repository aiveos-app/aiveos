import type {
  AgentInput,
  AgentItem,
  ApprovalPolicy,
  ConversationOperationStatus,
  ConversationTarget as ProtocolConversationTarget,
  SandboxMode,
  SessionSummary,
  TranscriptTurn,
} from '@aiveos/protocol'
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type { TurnPermissions } from '../providers/types.js'

export interface ConversationTarget extends ProtocolConversationTarget {
  sandbox?: SandboxMode
  approvalPolicy?: ApprovalPolicy
  scope?: string
  resolvedEffort?: string
  effectivePermissions?: TurnPermissions
}

export type StoredSessionSummary = SessionSummary & { manuallyNamed?: true }

export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    summary: text('summary', { mode: 'json' }).$type<StoredSessionSummary>().notNull(),
    activeBindingId: text('active_binding_id'),
    revision: integer('revision').notNull().default(0),
    deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [index('conversation_deleted').on(table.deleted)],
)

export const bindings = sqliteTable(
  'conversation_bindings',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    id: text('id').notNull().unique(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id),
    provider: text('provider').notNull(),
    nativeSessionId: text('native_session_id').notNull(),
    scope: text('scope').notNull(),
    coveredThrough: integer('covered_through').notNull().default(0),
    lastUsedAt: integer('last_used_at').notNull(),
  },
  (table) => [
    uniqueIndex('conversation_binding_native').on(table.provider, table.nativeSessionId, table.scope),
    index('conversation_binding_scope').on(table.conversationId, table.provider, table.scope),
    index('conversation_binding_native_session').on(table.nativeSessionId),
  ],
)

export const operations = sqliteTable(
  'conversation_operations',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    id: text('id').notNull(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id),
    input: text('input', { mode: 'json' }).$type<AgentInput[]>().notNull(),
    target: text('target', { mode: 'json' }).$type<ConversationTarget>().notNull(),
    status: text('status').$type<ConversationOperationStatus>().notNull().default('queued'),
    bindingId: text('binding_id').references(() => bindings.id),
    nativeTurnId: text('native_turn_id'),
    turnId: text('turn_id'),
    error: text('error'),
    handoff: text('handoff'),
    handoffThrough: integer('handoff_through'),
    retryOf: text('retry_of'),
    queuePosition: integer('queue_position'),
    effectiveModel: text('effective_model'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('conversation_operation_id').on(table.conversationId, table.id),
    uniqueIndex('conversation_operation_retry').on(table.conversationId, table.retryOf),
    index('conversation_operation_order').on(table.conversationId, table.seq),
    index('conversation_operation_status').on(table.conversationId, table.status, table.seq),
  ],
)

export const turns = sqliteTable(
  'conversation_turns',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    id: text('id').notNull(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id),
    bindingId: text('binding_id').references(() => bindings.id),
    nativeTurnId: text('native_turn_id'),
    metadata: text('metadata', { mode: 'json' }).$type<Omit<TranscriptTurn, 'id' | 'items'>>().notNull(),
  },
  (table) => [
    uniqueIndex('conversation_turn_id').on(table.conversationId, table.id),
    uniqueIndex('conversation_turn_native').on(table.bindingId, table.nativeTurnId),
    index('conversation_turn_order').on(table.conversationId, table.seq),
  ],
)

export const items = sqliteTable(
  'conversation_items',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    turnSeq: integer('turn_seq')
      .notNull()
      .references(() => turns.seq, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    value: text('value', { mode: 'json' }).$type<AgentItem>().notNull(),
  },
  (table) => [
    uniqueIndex('conversation_item_id').on(table.turnSeq, table.id),
    index('conversation_item_order').on(table.turnSeq, table.seq),
  ],
)
