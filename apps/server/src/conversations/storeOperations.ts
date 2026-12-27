import type { AgentInput, ConversationOperationStatus } from '@aiveos/protocol'
import { and, asc, eq, notInArray, sql } from 'drizzle-orm'
import type { drizzle } from 'drizzle-orm/node-sqlite'
import { operations, type ConversationTarget } from './schema.js'
import type { ConversationOperation, ConversationOperationPatch, ConversationRecord } from './storeTypes.js'

export interface OperationStoreHost {
  db: ReturnType<typeof drizzle>
  transaction<T>(work: () => T): T
  requireConversation(id: string): ConversationRecord
}

export class ConversationOperationStore {
  constructor(private readonly host: OperationStoreHost) {}

  enqueue(
    conversationId: string,
    operationId: string,
    input: AgentInput[],
    target: ConversationTarget,
  ): ConversationOperation {
    return this.host.transaction(() => {
      this.host.requireConversation(conversationId)
      const existing = this.getOperation(conversationId, operationId)
      if (existing) return existing

      const timestamp = Date.now()
      const inserted = this.host.db
        .insert(operations)
        .values({ id: operationId, conversationId, input, target, createdAt: timestamp, updatedAt: timestamp })
        .returning()
        .get()
      if (!inserted) throw new Error('Conversation operation was not saved')
      return inserted
    })
  }

  getOperation(conversationId: string, operationId: string): ConversationOperation | undefined {
    return this.host.db
      .select()
      .from(operations)
      .where(and(eq(operations.conversationId, conversationId), eq(operations.id, operationId)))
      .get()
  }

  confirmSend(conversationId: string, operationId: string): ConversationOperation | undefined {
    return this.host.transaction(() => {
      const conversation = this.host.requireConversation(conversationId)
      const recorded = this.getOperation(conversationId, operationId)
      if (recorded) return recorded.input.length ? recorded : undefined
      const now = Date.now()
      // Fence an unseen command before returning. A delayed original send
      // with this ID must never be admitted after the client moves on.
      this.host.db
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
    return this.host.transaction(() => {
      this.host.requireConversation(conversationId)
      const tried = this.host.db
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
      const operation = this.host.db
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
    return this.host.db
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
    return this.host.db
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
}
