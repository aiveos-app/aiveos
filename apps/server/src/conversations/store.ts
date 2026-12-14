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
import { and, asc, desc, eq, gt, lt, lte, notInArray, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-sqlite'
import { transcriptPage, type HistoryEntry, type PageRequest } from '../providers/page.js'
import { migrateConversations } from './migrations.js'
import {
  bindings,
  conversations,
  items,
  operations,
  turns,
  type ConversationTarget,
  type StoredSessionSummary,
} from './schema.js'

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

type NewBinding = Pick<ConversationBinding, 'provider' | 'nativeSessionId' | 'scope'>
type SummaryPatch = Partial<Omit<StoredSessionSummary, 'id'>>
type TurnRow = typeof turns.$inferSelect

export interface ConversationTurn {
  seq: number
  bindingId: string | null
  nativeTurnId: string | null
  turn: TranscriptTurn
}

function notFound(): Error {
  return Object.assign(new Error('Conversation not found'), { statusCode: 404 })
}

export class ConversationStore {
  #sqlite: DatabaseSync
  #db: ReturnType<typeof drizzle>
  #transactionDepth = 0

  constructor(stateDir?: string) {
    if (stateDir) mkdirSync(stateDir, { recursive: true })
    this.#sqlite = new DatabaseSync(stateDir ? join(stateDir, 'conversations.sqlite') : ':memory:')
    try {
      this.#sqlite.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL')
      migrateConversations(this.#sqlite)
      this.#db = drizzle({ client: this.#sqlite })
    } catch (error) {
      this.#sqlite.close()
      throw error
    }
  }

  close(): void {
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
    return matches.length === 1 ? matches[0] : undefined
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
      return updated
    })
  }

  coverBinding(bindingId: string, seq: number): void {
    this.#db
      .update(bindings)
      .set({ coveredThrough: seq })
      .where(and(eq(bindings.id, bindingId), lt(bindings.coveredThrough, seq)))
      .run()
  }

  enqueue(
    conversationId: string,
    operationId: string,
    input: AgentInput[],
    target: ConversationTarget,
  ): ConversationOperation {
    return this.transaction(() => {
      this.#requireConversation(conversationId)
      const existing = this.getOperation(conversationId, operationId)
      if (existing) return existing

      const timestamp = Date.now()
      const inserted = this.#db
        .insert(operations)
        .values({ id: operationId, conversationId, input, target, createdAt: timestamp, updatedAt: timestamp })
        .returning()
        .get()
      if (!inserted) throw new Error('Conversation operation was not saved')
      return inserted
    })
  }

  getOperation(conversationId: string, operationId: string): ConversationOperation | undefined {
    return this.#db
      .select()
      .from(operations)
      .where(and(eq(operations.conversationId, conversationId), eq(operations.id, operationId)))
      .get()
  }

  confirmSend(conversationId: string, operationId: string): ConversationOperation | undefined {
    return this.transaction(() => {
      const conversation = this.#requireConversation(conversationId)
      const recorded = this.getOperation(conversationId, operationId)
      if (recorded) return recorded.input.length ? recorded : undefined
      const now = Date.now()
      // Fence an unseen command before returning. A delayed original send
      // with this ID must never be admitted after the client moves on.
      this.#db
        .insert(operations)
        .values({
          id: operationId,
          conversationId,
          input: [],
          target: { provider: conversation.summary.provider },
          status: 'cancelled',
          createdAt: now,
          updatedAt: now,
        })
        .run()
      return undefined
    })
  }

  retry(
    conversationId: string,
    originalId: string,
    retryId: string,
    scope: string,
  ): { operation: ConversationOperation; original?: ConversationOperation } {
    return this.transaction(() => {
      this.#requireConversation(conversationId)
      const tried = this.#db
        .select()
        .from(operations)
        .where(and(eq(operations.conversationId, conversationId), eq(operations.retryOf, originalId)))
        .get()
      if (tried) return { operation: tried }

      const failed = this.getOperation(conversationId, originalId)
      if (!failed || failed.status !== 'failed' || failed.turnId) throw new Error('This message cannot be retried')
      const { resolvedEffort: _effort, effectivePermissions: _permissions, ...target } = failed.target
      if (this.getOperation(conversationId, retryId)) throw new Error('This message ID is already in use')
      const now = Date.now()
      const operation = this.#db
        .insert(operations)
        .values({
          id: retryId,
          conversationId,
          input: failed.input,
          target: { ...target, scope },
          retryOf: originalId,
          queuePosition: failed.queuePosition ?? failed.seq,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get()
      if (!operation) throw new Error('Conversation retry was not saved')
      const original = this.updateOperation(conversationId, originalId, { status: 'cancelled' }, 'failed')
      return { operation, original }
    })
  }

  listOperations(conversationId: string, opts: { includeSettled?: boolean } = {}): ConversationOperation[] {
    return this.#db
      .select()
      .from(operations)
      .where(
        and(
          eq(operations.conversationId, conversationId),
          opts.includeSettled ? undefined : notInArray(operations.status, ['completed', 'cancelled']),
        ),
      )
      .orderBy(sql`coalesce(${operations.queuePosition}, ${operations.seq})`, asc(operations.seq))
      .all()
  }

  updateOperation(
    conversationId: string,
    operationId: string,
    patch: ConversationOperationPatch,
    expectedStatus?: ConversationOperationStatus,
  ): ConversationOperation | undefined {
    return this.#db
      .update(operations)
      .set({ ...patch, updatedAt: Date.now() })
      .where(
        and(
          eq(operations.conversationId, conversationId),
          eq(operations.id, operationId),
          expectedStatus === undefined ? undefined : eq(operations.status, expectedStatus),
        ),
      )
      .returning()
      .get()
  }

  upsertTurn(
    conversationId: string,
    bindingId: string | null,
    turn: TranscriptTurn,
    nativeTurnId?: string | null,
  ): ConversationTurn {
    return this.transaction(() => {
      this.#requireConversation(conversationId)
      const previous = this.#findTurnRow(conversationId, turn.id)
      const { id, items: incomingItems, hasEarlierItems: _partial, ...metadata } = turn
      const values = {
        bindingId: bindingId ?? previous?.bindingId,
        nativeTurnId: nativeTurnId ?? previous?.nativeTurnId,
        metadata: { ...previous?.metadata, ...metadata },
      }
      const row = this.#db
        .insert(turns)
        .values({ id, conversationId, ...values })
        .onConflictDoUpdate({ target: [turns.conversationId, turns.id], set: values })
        .returning()
        .get()
      if (!row) throw new Error('Conversation turn was not saved')
      for (const item of incomingItems) this.#writeItem(row.seq, item)
      return this.#readTurn(row)
    })
  }

  upsertItem(conversationId: string, turnId: string, item: AgentItem): boolean {
    const row = this.#findTurnRow(conversationId, turnId)
    if (!row) return false
    this.#writeItem(row.seq, item)
    return true
  }

  replaceTurnItems(conversationId: string, turnId: string, replacement: AgentItem[]): void {
    this.transaction(() => {
      const turn = this.#findTurnRow(conversationId, turnId)
      if (!turn) return
      this.#db.delete(items).where(eq(items.turnSeq, turn.seq)).run()
      for (const item of replacement) this.#writeItem(turn.seq, item)
    })
  }

  findNativeTurn(conversationId: string, bindingId: string, nativeTurnId: string): ConversationTurn | undefined {
    const row = this.#db
      .select()
      .from(turns)
      .where(
        and(
          eq(turns.conversationId, conversationId),
          eq(turns.bindingId, bindingId),
          eq(turns.nativeTurnId, nativeTurnId),
        ),
      )
      .get()
    return row && this.#readTurn(row)
  }

  getTurn(conversationId: string, turnId: string): ConversationTurn | undefined {
    const row = this.#findTurnRow(conversationId, turnId)
    return row && this.#readTurn(row)
  }

  listTurns(
    conversationId: string,
    opts: { after?: number; before?: number; limit?: number; oldestFirst?: boolean } = {},
  ): ConversationTurn[] {
    return this.#db
      .select()
      .from(turns)
      .where(
        and(
          eq(turns.conversationId, conversationId),
          opts.after === undefined ? undefined : gt(turns.seq, opts.after),
          opts.before === undefined ? undefined : lt(turns.seq, opts.before),
        ),
      )
      .orderBy(opts.oldestFirst ? asc(turns.seq) : desc(turns.seq))
      .limit(opts.limit ?? -1)
      .all()
      .map((row) => this.#readTurn(row))
  }

  latestTurnSeq(conversationId: string): number {
    return (
      this.#db
        .select({ seq: turns.seq })
        .from(turns)
        .where(eq(turns.conversationId, conversationId))
        .orderBy(desc(turns.seq))
        .limit(1)
        .get()?.seq ?? 0
    )
  }

  firstUserMessage(conversationId: string): Extract<AgentItem, { kind: 'message' }> | undefined {
    const row = this.#db
      .select({ item: items.value })
      .from(turns)
      .innerJoin(items, eq(items.turnSeq, turns.seq))
      .where(
        and(
          eq(turns.conversationId, conversationId),
          sql`json_extract(${items.value}, '$.kind') = 'message' AND json_extract(${items.value}, '$.role') = 'user'`,
          sql`(trim(json_extract(${items.value}, '$.text'), char(9, 10, 13, 32)) <> '' OR json_array_length(${items.value}, '$.images') > 0)`,
        ),
      )
      .orderBy(asc(turns.seq), asc(items.seq))
      .limit(1)
      .get()
    return row?.item.kind === 'message' ? row.item : undefined
  }

  async transcript(conversationId: string, page: PageRequest = {}): Promise<Transcript | null> {
    const record = this.get(conversationId)
    if (!record || record.deleted) return null
    const history = await transcriptPage(
      conversationId,
      `conversation:${conversationId}:`,
      { limit: 60, ...page },
      (_depth, _source, anchorTurn) => this.#history(conversationId, anchorTurn),
    )
    return { session: record.summary, ...history }
  }

  #requireConversation(id: string): ConversationRecord {
    const current = this.get(id)
    if (!current || current.deleted) throw notFound()
    return current
  }

  #findTurnRow(conversationId: string, turnId: string): TurnRow | undefined {
    return this.#db
      .select()
      .from(turns)
      .where(and(eq(turns.conversationId, conversationId), eq(turns.id, turnId)))
      .get()
  }

  #writeItem(turnSeq: number, item: AgentItem): void {
    this.#db
      .insert(items)
      .values({ turnSeq, id: item.id, value: item })
      .onConflictDoUpdate({ target: [items.turnSeq, items.id], set: { value: item } })
      .run()
  }

  #readTurn(row: TurnRow): ConversationTurn {
    const entries = this.#db
      .select({ value: items.value })
      .from(items)
      .where(eq(items.turnSeq, row.seq))
      .orderBy(asc(items.seq))
      .all()
    return {
      seq: row.seq,
      bindingId: row.bindingId,
      nativeTurnId: row.nativeTurnId,
      turn: { ...row.metadata, id: row.id, items: entries.map(({ value }) => value) },
    }
  }

  async *#history(conversationId: string, anchorTurn?: string): AsyncIterable<HistoryEntry> {
    const anchor = anchorTurn === undefined ? undefined : this.#findTurnRow(conversationId, anchorTurn)
    if (anchorTurn !== undefined && !anchor) return
    let upperBound = anchor && lte(turns.seq, anchor.seq)
    const batchSize = 32
    for (;;) {
      const rows = this.#db
        .select()
        .from(turns)
        .where(and(eq(turns.conversationId, conversationId), upperBound))
        .orderBy(desc(turns.seq))
        .limit(batchSize + 1)
        .all()
      for (const [index, row] of rows.slice(0, batchSize).entries()) {
        yield { turn: this.#readTurn(row).turn, hasOlder: index + 1 < rows.length }
      }
      if (rows.length <= batchSize) return
      upperBound = lt(turns.seq, rows[batchSize - 1].seq)
    }
  }
}
