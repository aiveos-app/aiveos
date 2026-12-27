/**
 * Internal state container and pure utilities for `ClaudeEventMapper`.
 *
 * Holds the per-thread turn queue, streaming block buffers, item registry, and
 * pending tool table so the frame handlers and turn lifecycle coordinator can
 * operate on one shared state without circular imports.
 */
import { randomUUID } from 'node:crypto'
import type { AgentEvent, AgentItem } from '@aiveos/protocol'

export interface BlockState {
  kind: 'text' | 'thinking' | 'tool_use'
  itemId: string
  text: string
  /** tool_use only */
  toolUseId?: string
  name?: string
  /** True once we have emitted the terminal event for this block. */
  emitted: boolean
}

export interface TurnState {
  turnId: string
  /** The uuid WE assigned to the pushed user message, echoed back by the CLI. */
  commandUuid: string | null
}

export interface ClaudeMapperOptions {
  threadId: string
  emit: (event: AgentEvent) => void
  /** Injected for tests; defaults to crypto.randomUUID. */
  newId?: () => string
}

export class ClaudeMapperState {
  readonly threadId: string
  readonly emit: (event: AgentEvent) => void
  readonly newId: () => string

  /** The turn currently producing frames, if any. */
  turn: TurnState | null = null
  /** Turns pushed while another was running, awaiting their `result`. */
  queued: TurnState[] = []
  /** commandUuid -> turnId, so a `result` closes the right turn. */
  byCommand = new Map<string, string>()
  /** messageId -> (block index -> state). Keyed per assistant message. */
  blocks = new Map<string, Map<number, BlockState>>()
  /** The message id currently streaming, since deltas omit it. */
  currentMessageId: string | null = null
  /** toolUseId -> the item awaiting its result. */
  pendingTools = new Map<string, AgentItem>()
  /** Every item we have emitted, for live replay and transcript synthesis. */
  items = new Map<string, AgentItem>()
  /** itemId -> the turn that produced it. */
  itemTurn = new Map<string, string>()
  /** Set once any lifecycle frame proves the CLI supports them. */
  sawLifecycle = false
  /** Turns already closed, so `finish` can never double-emit. */
  closedTurns = new Set<string>()
  /** Turns we asked to stop, so their `result` reports "interrupted". */
  interruptedTurns = new Set<string>()
  retryNotice: Extract<AgentEvent, { kind: 'error' }> | null = null

  constructor(opts: ClaudeMapperOptions) {
    this.threadId = opts.threadId
    this.emit = opts.emit
    this.newId = opts.newId ?? (() => randomUUID())
  }

  /** The items belonging to one turn, in insertion order. */
  itemsForTurn(turnId: string): AgentItem[] {
    return [...this.items.values()].filter((item) => this.itemTurn.get(item.id) === turnId)
  }

  /**
   * Record an item and remember which turn owns it.
   *
   * Ownership is set on FIRST sighting only. A tool card is merged a second
   * time when its result lands, and by then `turn` may already have been
   * promoted to the next queued turn — letting that re-file the card would
   * move a finished card into the following turn.
   */
  track(item: AgentItem, turnId: string): void {
    this.items.set(item.id, item)
    if (!this.itemTurn.has(item.id)) this.itemTurn.set(item.id, turnId)
  }

  blockAt(index: unknown): BlockState | null {
    if (!this.currentMessageId) return null
    return this.blocks.get(this.currentMessageId)?.get(Number(index ?? 0)) ?? null
  }

  /**
   * Emit the authoritative item for a finished block.
   *
   * Text and reasoning are closed HERE, from the accumulated deltas, and the
   * `assistant` frame is ignored for them. Two reasons, both measured:
   *   - the assistant frame duplicates the text, and `Chat.tsx` renders both
   *     the card and the streaming tail, so the phone would show it twice;
   *   - a thinking block arrives in the assistant frame with EMPTY text (only
   *     its signature survives), so the deltas are the only copy that exists.
   */
  completeBlock(block: BlockState): void {
    if (block.emitted || !this.turn) return
    if (block.kind === 'tool_use') return // closed by the assistant frame / result

    block.emitted = true
    const item: AgentItem =
      block.kind === 'thinking'
        ? { kind: 'reasoning', id: block.itemId, summary: [], content: [block.text] }
        : { kind: 'message', id: block.itemId, role: 'assistant', text: block.text }

    this.track(item, this.turn.turnId)
    this.emit({
      kind: 'item.completed',
      threadId: this.threadId,
      turnId: this.turn.turnId,
      item,
    })
  }

  flushOpenBlocks(): void {
    const turnId = this.turn?.turnId
    if (!turnId) return
    for (const blocks of this.blocks.values()) {
      for (const block of blocks.values()) {
        if (block.kind === 'tool_use' || block.emitted) continue
        block.emitted = true
        const item: AgentItem =
          block.kind === 'thinking'
            ? { kind: 'reasoning', id: block.itemId, summary: [], content: [block.text] }
            : { kind: 'message', id: block.itemId, role: 'assistant', text: block.text }
        this.track(item, turnId)
        this.emit({ kind: 'item.completed', threadId: this.threadId, turnId, item })
      }
    }
  }

  emitStatusIdle(): void {
    this.emit({ kind: 'session.status', threadId: this.threadId, status: 'idle' })
  }

  updateItem(item: AgentItem): void {
    if (!this.turn) return
    this.track(item, this.turn.turnId)
    this.emit({ kind: 'item.updated', threadId: this.threadId, turnId: this.turn.turnId, item })
  }

  /**
   * Drop what only history needs after a turn closes.
   *
   * A finished turn is replayed from disk, so the mapper only has to answer
   * for the turn just closed, the one in flight and those queued behind it;
   * retaining every card of a long session would grow without bound to serve a
   * question nobody asks. The closed turn is kept on purpose — the CLI's
   * transcript lags the turn it belongs to, so the provider still needs these
   * items to render it.
   */
  pruneAfterClose(closedTurnId: string): void {
    const activeTurns = new Set<string>([...(this.turn ? [this.turn.turnId] : []), ...this.queued.map((t) => t.turnId)])
    const keep = new Set<string>([closedTurnId, ...activeTurns])
    for (const [itemId, ownerTurnId] of this.itemTurn) {
      if (keep.has(ownerTurnId)) continue
      this.itemTurn.delete(itemId)
      this.items.delete(itemId)
    }
    for (const [toolUseId, item] of this.pendingTools) {
      const ownerTurnId = this.itemTurn.get(item.id)
      if (!ownerTurnId || ownerTurnId === closedTurnId || !activeTurns.has(ownerTurnId)) {
        this.pendingTools.delete(toolUseId)
      }
    }
    for (const [cmdUuid, mappedTurnId] of this.byCommand) {
      if (mappedTurnId === closedTurnId || !activeTurns.has(mappedTurnId)) {
        this.byCommand.delete(cmdUuid)
      }
    }
  }
}

/**
 * Every send uuid a `result` frame echoes: the singular (the LAST consumed
 * send) plus the full list, which is what lets a consumer find its own send
 * anywhere in a merged batch or a turn that folded messages in.
 *
 * Empty when the frame names no send at all — a synthetic/meta turn the CLI
 * minted itself, or a zeroed/delivery-failure result.
 */
export function resultEchoes(msg: unknown): string[] {
  const frame = msg as { user_message_uuid?: unknown; user_message_uuids?: unknown }
  const echoes: string[] = Array.isArray(frame?.user_message_uuids)
    ? frame.user_message_uuids.filter((id: unknown): id is string => typeof id === 'string')
    : []
  const singular = typeof frame?.user_message_uuid === 'string' ? frame.user_message_uuid : undefined
  if (singular && !echoes.includes(singular)) echoes.push(singular)
  return echoes
}
