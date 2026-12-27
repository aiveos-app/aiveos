import type { TranscriptTurn } from '@aiveos/protocol'
import type { bindings, conversations, operations, StoredSessionSummary, turns } from './schema.js'

export type { ConversationTarget } from './schema.js'
export type ConversationRecord = typeof conversations.$inferSelect
export type ConversationBinding = typeof bindings.$inferSelect
export type ConversationOperation = typeof operations.$inferSelect
export type ConversationOperationPatch = Partial<
  Pick<
    ConversationOperation,
    | 'status'
    | 'bindingId'
    | 'nativeTurnId'
    | 'turnId'
    | 'error'
    | 'handoff'
    | 'handoffThrough'
    | 'effectiveModel'
    | 'target'
  >
>

export type NewBinding = Pick<ConversationBinding, 'provider' | 'nativeSessionId' | 'scope'>
export type SummaryPatch = Partial<Omit<StoredSessionSummary, 'id'>>
export type TurnRow = typeof turns.$inferSelect

export interface ConversationTurn {
  seq: number
  bindingId: string | null
  nativeTurnId: string | null
  turn: TranscriptTurn
}

export interface ConversationTurnMeta {
  seq: number
  id: string
  bindingId: string | null
  nativeTurnId: string | null
  status: TranscriptTurn['status']
  provider?: TranscriptTurn['provider']
  model?: TranscriptTurn['model']
  metadata: TurnRow['metadata']
}

export const CACHE_LIMIT = 512
export const IN_CHUNK_SIZE = 500

export function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V): void {
  cache.delete(key)
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, value)
}

export function toTurnMeta(row: TurnRow): ConversationTurnMeta {
  return {
    seq: row.seq,
    id: row.id,
    bindingId: row.bindingId,
    nativeTurnId: row.nativeTurnId,
    status: row.metadata.status,
    provider: row.metadata.provider,
    model: row.metadata.model,
    metadata: row.metadata,
  }
}

export function notFound(): Error {
  return Object.assign(new Error('Conversation not found'), { statusCode: 404 })
}
