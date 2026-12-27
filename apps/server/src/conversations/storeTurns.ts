import type { AgentItem, Transcript, TranscriptTurn } from '@aiveos/protocol'
import { and, asc, desc, eq, gt, inArray, lt, lte, sql } from 'drizzle-orm'
import type { drizzle } from 'drizzle-orm/node-sqlite'
import { transcriptPage, type HistoryEntry, type PageRequest } from '../providers/page.js'
import { items, turns } from './schema.js'
import {
  IN_CHUNK_SIZE,
  setBoundedCache,
  toTurnMeta,
  type ConversationRecord,
  type ConversationTurn,
  type ConversationTurnMeta,
  type TurnRow,
} from './storeTypes.js'

export interface TurnStoreHost {
  db: ReturnType<typeof drizzle>
  getTransactionDepth(): number
  transaction<T>(work: () => T): T
  getConversation(id: string): ConversationRecord | undefined
  requireConversation(id: string): ConversationRecord
}

export class ConversationTurnStore {
  #turnMetaCache = new Map<string, ConversationTurnMeta>()
  #latestTurnSeqCache = new Map<string, number>()

  constructor(private readonly host: TurnStoreHost) {}

  clearCaches(): void {
    this.#turnMetaCache.clear()
    this.#latestTurnSeqCache.clear()
  }

  invalidateConversation(conversationId: string): void {
    this.#turnMetaCache.clear()
    this.#latestTurnSeqCache.delete(conversationId)
  }

  upsertTurn(
    conversationId: string,
    bindingId: string | null,
    turn: TranscriptTurn,
    nativeTurnId?: string | null,
  ): ConversationTurn {
    return this.host.transaction(() => {
      this.host.requireConversation(conversationId)
      const previous = this.#findTurnRow(conversationId, turn.id)
      const { id, items: incomingItems, hasEarlierItems: _partial, ...metadata } = turn
      const values = {
        bindingId: bindingId ?? previous?.bindingId,
        nativeTurnId: nativeTurnId ?? previous?.nativeTurnId,
        metadata: { ...previous?.metadata, ...metadata },
      }
      const row = this.host.db
        .insert(turns)
        .values({ id, conversationId, ...values })
        .onConflictDoUpdate({ target: [turns.conversationId, turns.id], set: values })
        .returning()
        .get()
      if (!row) throw new Error('Conversation turn was not saved')
      this.#turnMetaCache.delete(`${conversationId}\0${id}`)
      this.#latestTurnSeqCache.delete(conversationId)
      for (const item of incomingItems) this.#writeItem(row.seq, item)
      return this.#readTurn(row)
    })
  }

  upsertItem(conversationId: string, turnId: string, item: AgentItem): boolean {
    const meta = this.getTurnMeta(conversationId, turnId)
    if (!meta) return false
    this.#writeItem(meta.seq, item)
    return true
  }

  replaceTurnItems(conversationId: string, turnId: string, replacement: AgentItem[]): void {
    this.host.transaction(() => {
      const turn = this.#findTurnRow(conversationId, turnId)
      if (!turn) return
      this.host.db.delete(items).where(eq(items.turnSeq, turn.seq)).run()
      for (const item of replacement) this.#writeItem(turn.seq, item)
    })
  }

  findNativeTurn(conversationId: string, bindingId: string, nativeTurnId: string): ConversationTurn | undefined {
    const row = this.host.db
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

  findNativeTurnMeta(
    conversationId: string,
    bindingId: string,
    nativeTurnId: string,
  ): ConversationTurnMeta | undefined {
    const row = this.host.db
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
    return row && toTurnMeta(row)
  }

  getTurnMeta(conversationId: string, turnId: string): ConversationTurnMeta | undefined {
    const cacheKey = `${conversationId}\0${turnId}`
    if (this.host.getTransactionDepth() === 0) {
      const cached = this.#turnMetaCache.get(cacheKey)
      if (cached) return cached
    }
    const row = this.#findTurnRow(conversationId, turnId)
    if (!row) return undefined
    const meta = toTurnMeta(row)
    if (this.host.getTransactionDepth() === 0) setBoundedCache(this.#turnMetaCache, cacheKey, meta)
    return meta
  }

  getTurn(conversationId: string, turnId: string): ConversationTurn | undefined {
    const row = this.#findTurnRow(conversationId, turnId)
    return row && this.#readTurn(row)
  }

  listTurns(
    conversationId: string,
    opts: { after?: number; before?: number; limit?: number; oldestFirst?: boolean } = {},
  ): ConversationTurn[] {
    const rows = this.host.db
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
    return this.#readTurns(rows)
  }

  latestTurnSeq(conversationId: string): number {
    if (this.host.getTransactionDepth() === 0) {
      const cached = this.#latestTurnSeqCache.get(conversationId)
      if (cached !== undefined) return cached
    }
    const seq =
      this.host.db
        .select({ seq: turns.seq })
        .from(turns)
        .where(eq(turns.conversationId, conversationId))
        .orderBy(desc(turns.seq))
        .limit(1)
        .get()?.seq ?? 0
    if (this.host.getTransactionDepth() === 0) setBoundedCache(this.#latestTurnSeqCache, conversationId, seq)
    return seq
  }

  firstUserMessage(conversationId: string): Extract<AgentItem, { kind: 'message' }> | undefined {
    const row = this.host.db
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
    const record = this.host.getConversation(conversationId)
    if (!record || record.deleted) return null
    const history = await transcriptPage(
      conversationId,
      `conversation:${conversationId}:`,
      { limit: 60, ...page },
      (_depth, _source, anchorTurn) => this.#history(conversationId, anchorTurn),
    )
    return { session: record.summary, ...history }
  }

  #findTurnRow(conversationId: string, turnId: string): TurnRow | undefined {
    return this.host.db
      .select()
      .from(turns)
      .where(and(eq(turns.conversationId, conversationId), eq(turns.id, turnId)))
      .get()
  }

  #writeItem(turnSeq: number, item: AgentItem): void {
    this.host.db
      .insert(items)
      .values({ turnSeq, id: item.id, value: item })
      .onConflictDoUpdate({ target: [items.turnSeq, items.id], set: { value: item } })
      .run()
  }

  #readTurn(row: TurnRow): ConversationTurn {
    const entries = this.host.db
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

  #readTurns(rows: TurnRow[]): ConversationTurn[] {
    if (!rows.length) return []
    if (rows.length === 1) return [this.#readTurn(rows[0])]
    const turnSeqs = rows.map((row) => row.seq)
    const byTurnSeq = new Map<number, AgentItem[]>()
    for (let i = 0; i < turnSeqs.length; i += IN_CHUNK_SIZE) {
      const chunk = turnSeqs.slice(i, i + IN_CHUNK_SIZE)
      const entries = this.host.db
        .select({ turnSeq: items.turnSeq, value: items.value })
        .from(items)
        .where(inArray(items.turnSeq, chunk))
        .orderBy(asc(items.turnSeq), asc(items.seq))
        .all()
      for (const entry of entries) {
        const list = byTurnSeq.get(entry.turnSeq)
        if (list) list.push(entry.value)
        else byTurnSeq.set(entry.turnSeq, [entry.value])
      }
    }
    return rows.map((row) => ({
      seq: row.seq,
      bindingId: row.bindingId,
      nativeTurnId: row.nativeTurnId,
      turn: { ...row.metadata, id: row.id, items: byTurnSeq.get(row.seq) ?? [] },
    }))
  }

  async *#history(conversationId: string, anchorTurn?: string): AsyncIterable<HistoryEntry> {
    const anchor = anchorTurn === undefined ? undefined : this.#findTurnRow(conversationId, anchorTurn)
    if (anchorTurn !== undefined && !anchor) return
    let upperBound = anchor && lte(turns.seq, anchor.seq)
    const batchSize = 32
    for (;;) {
      const rows = this.host.db
        .select()
        .from(turns)
        .where(and(eq(turns.conversationId, conversationId), upperBound))
        .orderBy(desc(turns.seq))
        .limit(batchSize + 1)
        .all()
      const hydrated = this.#readTurns(rows.slice(0, batchSize))
      for (const [index, entry] of hydrated.entries()) {
        yield { turn: entry.turn, hasOlder: index + 1 < rows.length }
      }
      if (rows.length <= batchSize) return
      upperBound = lt(turns.seq, rows[batchSize - 1].seq)
    }
  }
}
