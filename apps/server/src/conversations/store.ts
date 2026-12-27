import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  AgentInput,
  AgentItem,
  ConversationOperationStatus,
  SessionSummary,
  Transcript,
  TranscriptTurn,
} from '@aiveos/protocol'
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-sqlite'
import type { PageRequest } from '../providers/page.js'
import { migrateConversations } from './migrations.js'
import { bindings, conversations, operations, turns, type ConversationTarget } from './schema.js'
import { ConversationOperationStore } from './storeOperations.js'
import { ConversationTurnStore } from './storeTurns.js'
import {
  IN_CHUNK_SIZE,
  notFound,
  setBoundedCache,
  type ConversationBinding,
  type ConversationOperation,
  type ConversationOperationPatch,
  type ConversationRecord,
  type ConversationTurn,
  type ConversationTurnMeta,
  type NewBinding,
  type SummaryPatch,
} from './storeTypes.js'

export type {
  ConversationBinding,
  ConversationOperation,
  ConversationOperationPatch,
  ConversationRecord,
  ConversationTarget,
  ConversationTurn,
  ConversationTurnMeta,
} from './storeTypes.js'

export class ConversationStore {
  #sqlite: DatabaseSync
  #db: ReturnType<typeof drizzle>
  #operations: ConversationOperationStore
  #turns: ConversationTurnStore
  #transactionDepth = 0
  #nativeBindingCache = new Map<string, ConversationBinding | undefined>()

  constructor(stateDir?: string) {
    if (stateDir) mkdirSync(stateDir, { recursive: true })
    this.#sqlite = new DatabaseSync(stateDir ? join(stateDir, 'conversations.sqlite') : ':memory:')
    try {
      this.#sqlite.exec(
        'PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY',
      )
      migrateConversations(this.#sqlite)
      this.#db = drizzle({ client: this.#sqlite })
      this.#operations = new ConversationOperationStore({
        db: this.#db,
        transaction: (work) => this.transaction(work),
        requireConversation: (id) => this.#requireConversation(id),
      })
      this.#turns = new ConversationTurnStore({
        db: this.#db,
        getTransactionDepth: () => this.#transactionDepth,
        transaction: (work) => this.transaction(work),
        getConversation: (id) => this.get(id),
        requireConversation: (id) => this.#requireConversation(id),
      })
    } catch (error) {
      this.#sqlite.close()
      throw error
    }
  }

  #clearCaches(): void {
    this.#nativeBindingCache.clear()
    this.#turns.clearCaches()
  }

  close(): void {
    this.#clearCaches()
    this.#sqlite.close()
  }

  transaction<T>(work: () => T): T {
    const depth = this.#transactionDepth
    const savepoint = `conversation_${depth}`
    this.#sqlite.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`)
    this.#transactionDepth++
    try {
      const result = work()
      if (result instanceof Promise) throw new TypeError('Conversation transactions require synchronous work')
      this.#sqlite.exec(depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`)
      return result
    } catch (error) {
      this.#clearCaches()
      this.#sqlite.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`)
      throw error
    } finally {
      this.#transactionDepth--
    }
  }

  create(summary: SessionSummary, binding?: NewBinding): ConversationRecord {
    return this.transaction(() => {
      const existing = this.get(summary.id)
      if (existing) return existing
      this.#db.insert(conversations).values({ id: summary.id, summary }).run()
      if (binding) {
        const native = this.addBinding(summary.id, binding)
        return this.activateBinding(summary.id, native.id)
      }
      return this.#requireConversation(summary.id)
    })
  }

  get(id: string): ConversationRecord | undefined {
    return this.#db.select().from(conversations).where(eq(conversations.id, id)).get()
  }

  list(): ConversationRecord[] {
    return this.#db.select().from(conversations).where(eq(conversations.deleted, false)).all()
  }

  updateSummary(id: string, patch: SummaryPatch): ConversationRecord {
    return this.transaction(() => {
      const current = this.#requireConversation(id)
      const summary = { ...current.summary, ...patch, id }
      const updated = this.#db
        .update(conversations)
        .set({ summary, revision: sql`${conversations.revision} + 1` })
        .where(eq(conversations.id, id))
        .returning()
        .get()
      if (!updated) throw notFound()
      return updated
    })
  }

  remove(id: string): void {
    this.transaction(() => {
      const current = this.get(id)
      if (!current || current.deleted) return
      const { provider, createdAt } = current.summary
      this.#db.delete(turns).where(eq(turns.conversationId, id)).run()
      this.#db.delete(operations).where(eq(operations.conversationId, id)).run()
      this.#db
        .update(conversations)
        .set({
          deleted: true,
          activeBindingId: null,
          revision: sql`${conversations.revision} + 1`,
          summary: {
            id,
            provider,
            createdAt,
            updatedAt: Date.now(),
            title: '',
            preview: '',
            cwd: '',
            status: 'idle',
            needsAttention: false,
          },
        })
        .where(eq(conversations.id, id))
        .run()
      this.#nativeBindingCache.clear()
      this.#turns.invalidateConversation(id)
    })
  }

  getBinding(bindingId: string): ConversationBinding | undefined {
    return this.#db.select().from(bindings).where(eq(bindings.id, bindingId)).get()
  }

  findBinding(conversationId: string, provider: string, scope: string): ConversationBinding | undefined {
    return this.#db
      .select()
      .from(bindings)
      .where(
        and(eq(bindings.conversationId, conversationId), eq(bindings.provider, provider), eq(bindings.scope, scope)),
      )
      .orderBy(desc(bindings.lastUsedAt), desc(bindings.seq))
      .limit(1)
      .get()
  }

  findNativeBinding(provider: string, nativeSessionId: string, scope?: string): ConversationBinding | undefined {
    const cacheKey = `${provider}\0${nativeSessionId}\0${scope === undefined ? '\x00*' : scope}`
    if (this.#transactionDepth === 0 && this.#nativeBindingCache.has(cacheKey)) {
      return this.#nativeBindingCache.get(cacheKey)
    }
    const matches = this.#db
      .select()
      .from(bindings)
      .where(
        and(
          eq(bindings.provider, provider),
          eq(bindings.nativeSessionId, nativeSessionId),
          scope === undefined ? undefined : eq(bindings.scope, scope),
        ),
      )
      .limit(2)
      .all()
    const found = matches.length === 1 ? matches[0] : undefined
    if (this.#transactionDepth === 0) setBoundedCache(this.#nativeBindingCache, cacheKey, found)
    return found
  }

  findBoundNativeKeys(pairs: ReadonlyArray<{ provider: string; nativeSessionId: string }>): Set<string> {
    const result = new Set<string>()
    if (!pairs.length) return result
    const uniqueNativeIds = [...new Set(pairs.map((pair) => pair.nativeSessionId))]
    for (let i = 0; i < uniqueNativeIds.length; i += IN_CHUNK_SIZE) {
      const chunk = uniqueNativeIds.slice(i, i + IN_CHUNK_SIZE)
      const rows = this.#db
        .select({ provider: bindings.provider, nativeSessionId: bindings.nativeSessionId })
        .from(bindings)
        .where(inArray(bindings.nativeSessionId, chunk))
        .all()
      for (const row of rows) {
        result.add(`${row.provider}\0${row.nativeSessionId}`)
      }
    }
    return result
  }

  activeProviderState(provider: string): { hasActiveOrBusy: boolean; activeNativeSessionIds: string[] } {
    const rows = this.#sqlite
      .prepare(
        `SELECT
          CASE
            WHEN (json_extract(c.summary, '$.provider') = ? AND json_extract(c.summary, '$.status') IN ('working', 'waitingInput', 'waitingApproval'))
              OR EXISTS (
                SELECT 1 FROM conversation_operations o
                WHERE o.conversation_id = c.id
                  AND o.status IN ('dispatching', 'accepted')
                  AND json_extract(o.target, '$.provider') = ?
              )
            THEN 1 ELSE 0
          END AS is_active,
          CASE WHEN b.provider = ? THEN b.native_session_id ELSE NULL END AS native_session_id
        FROM conversations c
        LEFT JOIN conversation_bindings b ON b.id = c.active_binding_id
        WHERE c.deleted = 0
          AND (
            (json_extract(c.summary, '$.provider') = ? AND json_extract(c.summary, '$.status') IN ('working', 'waitingInput', 'waitingApproval'))
            OR b.provider = ?
            OR EXISTS (
              SELECT 1 FROM conversation_operations o
              WHERE o.conversation_id = c.id
                AND o.status IN ('dispatching', 'accepted')
                AND json_extract(o.target, '$.provider') = ?
            )
          )`,
      )
      .all(provider, provider, provider, provider, provider, provider) as unknown as {
      is_active: number
      native_session_id: string | null
    }[]
    let hasActiveOrBusy = false
    const activeNativeSessionIds: string[] = []
    for (const row of rows) {
      if (row.is_active === 1) hasActiveOrBusy = true
      if (row.native_session_id) activeNativeSessionIds.push(row.native_session_id)
    }
    return { hasActiveOrBusy, activeNativeSessionIds }
  }

  hasNativeBinding(nativeSessionId: string, provider?: string): boolean {
    return Boolean(
      this.#db
        .select({ id: bindings.id })
        .from(bindings)
        .where(
          and(
            eq(bindings.nativeSessionId, nativeSessionId),
            provider === undefined ? undefined : eq(bindings.provider, provider),
          ),
        )
        .limit(1)
        .get(),
    )
  }

  addBinding(conversationId: string, binding: NewBinding): ConversationBinding {
    const current = this.#requireConversation(conversationId)
    const { provider, nativeSessionId, scope } = binding
    const inserted = this.#db
      .insert(bindings)
      .values({
        id: randomUUID(),
        conversationId: current.id,
        provider,
        nativeSessionId,
        scope,
        lastUsedAt: Date.now(),
      })
      .onConflictDoNothing()
      .returning()
      .get()
    const result = inserted ?? this.findNativeBinding(provider, nativeSessionId, scope)
    if (!result || result.conversationId !== current.id) {
      throw Object.assign(new Error('Native session belongs to another conversation'), { statusCode: 409 })
    }
    this.#nativeBindingCache.clear()
    return result
  }

  activateBinding(conversationId: string, bindingId: string, patch: SummaryPatch = {}): ConversationRecord {
    return this.transaction(() => {
      const current = this.#requireConversation(conversationId)
      const binding = this.getBinding(bindingId)
      if (!binding || binding.conversationId !== current.id) throw notFound()
      const previous = this.findBinding(conversationId, binding.provider, binding.scope)
      this.#db
        .update(bindings)
        .set({ lastUsedAt: Math.max(Date.now(), (previous?.lastUsedAt ?? 0) + 1) })
        .where(eq(bindings.id, bindingId))
        .run()
      const summary = { ...current.summary, ...patch, id: current.id, provider: binding.provider }
      const updated = this.#db
        .update(conversations)
        .set({ activeBindingId: bindingId, summary, revision: sql`${conversations.revision} + 1` })
        .where(eq(conversations.id, conversationId))
        .returning()
        .get()
      if (!updated) throw notFound()
      this.#nativeBindingCache.clear()
      return updated
    })
  }

  coverBinding(bindingId: string, seq: number): void {
    this.#db
      .update(bindings)
      .set({ coveredThrough: seq })
      .where(and(eq(bindings.id, bindingId), lt(bindings.coveredThrough, seq)))
      .run()
    this.#nativeBindingCache.clear()
  }

  enqueue(
    conversationId: string,
    operationId: string,
    input: AgentInput[],
    target: ConversationTarget,
  ): ConversationOperation {
    return this.#operations.enqueue(conversationId, operationId, input, target)
  }

  getOperation(conversationId: string, operationId: string): ConversationOperation | undefined {
    return this.#operations.getOperation(conversationId, operationId)
  }

  confirmSend(conversationId: string, operationId: string): ConversationOperation | undefined {
    return this.#operations.confirmSend(conversationId, operationId)
  }

  retry(
    conversationId: string,
    originalId: string,
    retryId: string,
    scope: string,
  ): { operation: ConversationOperation; original?: ConversationOperation } {
    return this.#operations.retry(conversationId, originalId, retryId, scope)
  }

  listOperations(conversationId: string, opts: { includeSettled?: boolean } = {}): ConversationOperation[] {
    return this.#operations.listOperations(conversationId, opts)
  }

  updateOperation(
    conversationId: string,
    operationId: string,
    patch: ConversationOperationPatch,
    expectedStatus?: ConversationOperationStatus,
  ): ConversationOperation | undefined {
    return this.#operations.updateOperation(conversationId, operationId, patch, expectedStatus)
  }

  upsertTurn(
    conversationId: string,
    bindingId: string | null,
    turn: TranscriptTurn,
    nativeTurnId?: string | null,
  ): ConversationTurn {
    return this.#turns.upsertTurn(conversationId, bindingId, turn, nativeTurnId)
  }

  upsertItem(conversationId: string, turnId: string, item: AgentItem): boolean {
    return this.#turns.upsertItem(conversationId, turnId, item)
  }

  replaceTurnItems(conversationId: string, turnId: string, replacement: AgentItem[]): void {
    this.#turns.replaceTurnItems(conversationId, turnId, replacement)
  }

  findNativeTurn(conversationId: string, bindingId: string, nativeTurnId: string): ConversationTurn | undefined {
    return this.#turns.findNativeTurn(conversationId, bindingId, nativeTurnId)
  }

  findNativeTurnMeta(
    conversationId: string,
    bindingId: string,
    nativeTurnId: string,
  ): ConversationTurnMeta | undefined {
    return this.#turns.findNativeTurnMeta(conversationId, bindingId, nativeTurnId)
  }

  getTurnMeta(conversationId: string, turnId: string): ConversationTurnMeta | undefined {
    return this.#turns.getTurnMeta(conversationId, turnId)
  }

  getTurn(conversationId: string, turnId: string): ConversationTurn | undefined {
    return this.#turns.getTurn(conversationId, turnId)
  }

  listTurns(
    conversationId: string,
    opts: { after?: number; before?: number; limit?: number; oldestFirst?: boolean } = {},
  ): ConversationTurn[] {
    return this.#turns.listTurns(conversationId, opts)
  }

  latestTurnSeq(conversationId: string): number {
    return this.#turns.latestTurnSeq(conversationId)
  }

  firstUserMessage(conversationId: string): Extract<AgentItem, { kind: 'message' }> | undefined {
    return this.#turns.firstUserMessage(conversationId)
  }

  async transcript(conversationId: string, page: PageRequest = {}): Promise<Transcript | null> {
    return this.#turns.transcript(conversationId, page)
  }

  #requireConversation(id: string): ConversationRecord {
    const current = this.get(id)
    if (!current || current.deleted) throw notFound()
    return current
  }
}
