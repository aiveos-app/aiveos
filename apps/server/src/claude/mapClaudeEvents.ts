/**
 * Translation layer: Claude Agent SDK messages -> normalized AgentEvent.
 *
 * Everything Claude-specific about the event stream lives here and in its
 * sibling modules (`mapUtils.ts`, `mapState.ts`, `mapFrameHandlers.ts`). The
 * rest of the server (and the entire web client) only sees AgentEvent.
 *
 * Unlike the Codex mapper this cannot be a pure `(method, params) => event`
 * function, because turns, block ids and tool pairings are state that spans
 * messages. So it is split: pure helpers live in `mapUtils.ts` (unit-tested
 * against literal captured frames) and `ClaudeEventMapper` here is the stateful
 * class fed real frame sequences.
 *
 * Every shape and ordering claim in here was captured from a live run of
 * `scripts/capture-claude.ts` against claude-code 2.1.273 — see the notes on
 * each decision for what the wire actually did.
 */
import type { AgentEvent, AgentItem } from '@aiveos/protocol'
import { handleAssistantFrame, handleStreamEventFrame, handleSystemFrame, handleUserFrame } from './mapFrameHandlers.js'
import { ClaudeMapperState, resultEchoes, type ClaudeMapperOptions, type TurnState } from './mapState.js'
import { mapResultUsage } from './mapUtils.js'

export { resultEchoes, type ClaudeMapperOptions } from './mapState.js'

/**
 * Consumes SDK messages for one thread and produces AgentEvents.
 *
 * Turn boundaries are exact rather than inferred. A `result` frame carries
 * `user_message_uuid`, the uuid we stamped on the message we pushed, so a turn
 * is closed by identity instead of by counting results. Turns are serialized
 * by the CLI: a message pushed mid-turn queues and runs as its OWN turn
 * afterwards (captured: two pushes → two `result` frames, each `num_turns: 1`),
 * never folded into the running one.
 */
export class ClaudeEventMapper {
  readonly threadId: string
  #state: ClaudeMapperState

  constructor(opts: ClaudeMapperOptions) {
    this.threadId = opts.threadId
    this.#state = new ClaudeMapperState(opts)
  }

  // ------------------------------------------------------------ public API

  get retryNotice(): Extract<AgentEvent, { kind: 'error' }> | null {
    return this.#state.retryNotice
  }

  set retryNotice(value: Extract<AgentEvent, { kind: 'error' }> | null) {
    this.#state.retryNotice = value
  }

  get activeTurnId(): string | null {
    return this.#state.turn?.turnId ?? null
  }

  get hasPendingWork(): boolean {
    return this.#state.turn !== null || this.#state.queued.length > 0
  }

  /**
   * Every live item, in insertion order.
   *
   * This spans the whole session, which is what a reconnect needs (the client
   * may have no history at all and an item is better than a gap). It is the
   * WRONG list for a transcript, though: `getTranscript` appends the live turn
   * AFTER the replayed history, so handing it every item would render every
   * earlier turn a second time. Use `itemsForTurn` there.
   */
  get items(): AgentItem[] {
    return [...this.#state.items.values()]
  }

  /** The items belonging to one turn, in insertion order. */
  itemsForTurn(turnId: string): AgentItem[] {
    return this.#state.itemsForTurn(turnId)
  }

  /**
   * Record a user message we are about to push. Returns the turn id to use in
   * `turn.started`.
   *
   * The CLI echoes `commandUuid` back on the `result` frame, which is what lets
   * us close exactly this turn even when several are queued.
   */
  beginTurn(text: string, commandUuid: string | null, imageIds?: string[]): { turnId: string; started: boolean } {
    const turn: TurnState = { turnId: commandUuid ? `claude:turn:${commandUuid}` : this.#state.newId(), commandUuid }
    if (commandUuid) this.#state.byCommand.set(commandUuid, turn.turnId)

    // The user's own bubble. Emitted here rather than from the SDK's `user`
    // frames, which are polluted: the CLI injects system-reminders and echoes
    // a subagent's prompt onto the main thread, so trusting them makes the
    // phone display the user "saying" things they never typed. The same is
    // true of the images — which is why their tokens arrive as an argument
    // rather than being read from those frames.
    const item: AgentItem = {
      kind: 'message',
      id: `claude:user:${commandUuid ?? turn.turnId}`,
      role: 'user',
      text,
      // Absent rather than empty for the usual no-image case; this item is
      // asserted exactly by `mapClaudeEvents.test.ts`.
      ...(imageIds?.length ? { images: imageIds } : {}),
      // Stamped here, at the moment the message was accepted, rather than
      // derived from the turn: a queued or steered prompt can enter the turn
      // minutes later and still must show when it was typed.
      at: Date.now(),
    }
    // Filed against ITS OWN turn, not the active one: a queued push arrives
    // while the previous turn is still running, and the bubble must travel
    // with the turn it will start.
    this.#state.track(item, turn.turnId)

    // A turn already running means this one queues. The CLI runs them strictly
    // in order, so it starts the moment the active one reports its `result`.
    if (this.#state.turn) {
      this.#state.queued.push(turn)
      return { turnId: turn.turnId, started: false }
    }

    this.#state.turn = turn
    this.#state.emit({ kind: 'item.completed', threadId: this.threadId, turnId: turn.turnId, item })
    this.#state.emit({ kind: 'turn.started', threadId: this.threadId, turnId: turn.turnId })
    this.#state.emit({ kind: 'session.status', threadId: this.threadId, status: 'working' })
    return { turnId: turn.turnId, started: true }
  }

  /**
   * Fold a message into the turn that is already running.
   *
   * The CLI keeps reading its input stream while a turn runs, and a message
   * that arrives then is delivered to the model at the next boundary INSIDE
   * that same turn: one `result`, one `turn.completed`. (Measured with a
   * running Bash call: the command was not cancelled; the reply came once the
   * tool returned.) That is the same shape as Codex's `turn/steer`, so the
   * bubble is filed against the active turn and `turn.started` is not emitted
   * again.
   *
   * `commandUuid` is mapped to the active turn as well: the measured result
   * frame echoes the uuid of the prompt that STARTED the turn, which is
   * already mapped, but the SDK documents that a folded send takes the echo
   * over on a synthetic/meta turn. Either way the outcome must resolve to this
   * turn — leaving the folded uuid unknown made a fold-taken echo look like a
   * foreign result.
   *
   * With no active turn there is nothing to fold into; fall back to starting
   * one so a heartbeat that arrives a moment late is still delivered.
   */
  interject(text: string, commandUuid: string | null, imageIds?: string[]): { turnId: string; folded: boolean } {
    const turn = this.#state.turn
    if (!turn) return { ...this.beginTurn(text, commandUuid, imageIds), folded: false }

    const item: AgentItem = {
      kind: 'message',
      id: `claude:user:${commandUuid ?? turn.turnId}`,
      role: 'user',
      text,
      ...(imageIds?.length ? { images: imageIds } : {}),
      // Its own clock: this message was typed after the turn started.
      at: Date.now(),
    }
    this.#state.track(item, turn.turnId)
    if (commandUuid) this.#state.byCommand.set(commandUuid, turn.turnId)
    this.#state.emit({ kind: 'item.completed', threadId: this.threadId, turnId: turn.turnId, item })
    return { turnId: turn.turnId, folded: true }
  }

  /** Feed one SDK message. Unknown message types are ignored by design. */
  handle(msg: any): void {
    if (msg?.type === 'stream_event') this.#state.retryNotice = null
    switch (msg?.type) {
      case 'system':
        handleSystemFrame(this.#state, msg)
        return
      case 'stream_event':
        handleStreamEventFrame(this.#state, msg)
        return
      case 'assistant':
        handleAssistantFrame(this.#state, msg)
        return
      case 'user':
        handleUserFrame(this.#state, msg)
        return
      case 'result':
        this.#handleResult(msg)
        return
      default:
        // `command_lifecycle` is informational: turns are already serialized
        // correctly by beginTurn/handleResult. It is only used to learn that
        // the CLI supports queued turns at all.
        if (msg?.type === 'command_lifecycle') this.#state.sawLifecycle = true
        return
    }
  }

  /**
   * Close any open turn. Idempotent, and safe to call when nothing is running.
   *
   * This is the crash backstop: exactly one `turn.completed` per turn id, so a
   * client that only tracks `turnStatus` can never be stranded in "运行中"
   * after a subprocess dies.
   */
  finish(status: 'completed' | 'interrupted' | 'failed', error?: string, turnId?: string): void {
    const target = turnId ?? this.#state.turn?.turnId ?? null
    if (!target || this.#state.closedTurns.has(target)) {
      if (!target) {
        this.#state.flushOpenBlocks()
        this.#state.blocks.clear()
        this.#state.currentMessageId = null
        this.#state.emitStatusIdle()
      }
      return
    }

    const closingActive = this.#state.turn?.turnId === target
    if (closingActive) {
      // Flush blocks that were mid-stream: an interrupt means `content_block_stop`
      // never arrives, and dropping the buffer would erase the text the user was
      // already reading.
      this.#state.flushOpenBlocks()
      this.#state.blocks.clear()
      this.#state.currentMessageId = null
    }
    const failure = this.itemsForTurn(target).find((item) => item.kind === 'error')
    if (status !== 'interrupted' && failure?.kind === 'error') {
      status = 'failed'
      error ||= failure.message
    }
    if (status === 'failed' && !failure) {
      const item: AgentItem = {
        kind: 'error',
        id: `turn-error:${target}`,
        message: error || '代理执行失败，未返回具体原因。',
      }
      this.#state.track(item, target)
      this.#state.emit({ kind: 'item.completed', threadId: this.threadId, turnId: target, item })
    }
    this.#state.retryNotice = null
    this.#state.closedTurns.add(target)
    if (this.#state.closedTurns.size > 256) {
      const oldest = this.#state.closedTurns.values().next().value
      if (oldest) this.#state.closedTurns.delete(oldest)
    }
    this.#state.interruptedTurns.delete(target)
    this.#state.emit({
      kind: 'turn.completed',
      threadId: this.threadId,
      turnId: target,
      status,
      error: error ? { message: error } : null,
    })

    if (closingActive) this.#state.turn = null

    // The CLI has already begun the next queued turn by the time a result
    // lands, so promoting one here keeps `turn.started` ahead of its frames.
    const next = closingActive ? this.#state.queued.shift() : undefined
    if (next) {
      this.#state.turn = next
      this.#state.emit({ kind: 'turn.started', threadId: this.threadId, turnId: next.turnId })
      this.#state.emit({ kind: 'session.status', threadId: this.threadId, status: 'working' })
    } else if (closingActive) {
      this.#state.emitStatusIdle()
    }

    this.#state.pruneAfterClose(target)
  }

  /** Remove a queued turn that was cancelled before starting. */
  cancelQueuedTurn(turnId: string): boolean {
    const index = this.#state.queued.findIndex((t) => t.turnId === turnId)
    if (index < 0) return false
    const [removed] = this.#state.queued.splice(index, 1)
    if (removed?.commandUuid) this.#state.byCommand.delete(removed.commandUuid)
    for (const [itemId, ownerTurnId] of this.#state.itemTurn) {
      if (ownerTurnId !== turnId) continue
      this.#state.itemTurn.delete(itemId)
      this.#state.items.delete(itemId)
    }
    return true
  }

  /**
   * Declare that we asked this turn to stop, so its `result` frame is filed as
   * "interrupted" rather than "completed" (see `#handleResult`).
   */
  markInterrupted(turnId: string): void {
    this.#state.interruptedTurns.add(turnId)
  }

  /** Note that an approval is blocking the current turn. */
  noteAwaitingApproval(): void {
    this.#state.emit({ kind: 'session.status', threadId: this.threadId, status: 'waitingApproval' })
  }

  /** Note that an approval was answered and work resumes. */
  noteApprovalResolved(): void {
    if (this.#state.turn) {
      this.#state.emit({ kind: 'session.status', threadId: this.threadId, status: 'working' })
    }
  }

  // ------------------------------------------------------------- turn result

  #handleResult(msg: any): void {
    // The SDK lists every send this turn consumed (`user_message_uuids`), of
    // which the singular echo names only the last one. Binding by the list is
    // what the field is for: a merged batch or a folded steer can make the
    // singular name a send that is not the one that opened our turn.
    const echoes = resultEchoes(msg)

    let turnId: string | undefined
    for (const echo of echoes) {
      turnId = this.#state.byCommand.get(echo) ?? turnId
      this.#state.byCommand.delete(echo)
    }

    // A SUCCESSFUL result that names no send of ours is not our turn. On resume
    // the CLI drains queued `<task-notification>` events as synthetic meta
    // turns and writes their result before the prompt's turn even starts; such
    // a result carries no `user_message_uuid` (the CLI minted that turn itself)
    // or only the meta prompt's. Closing the active turn on it used to seal the
    // user's turn half a second in: every later frame is dropped by the
    // null-turn guards, and `getTranscript` keeps slicing the JSONL copy out,
    // so the phone shows an empty completed turn that no reload can repair.
    //
    // Failures keep the old fallback — an anonymous error result is how an API
    // failure that never got a turn echo (500 / zeroed startup result) is
    // reported, and `mapClaudeEvents.test.ts` pins that shape.
    if (!turnId && (echoes.length > 0 || !msg?.is_error)) return

    if (msg?.usage) {
      const targetTurn = turnId ?? this.#state.turn?.turnId
      if (targetTurn) {
        this.#state.emit({
          kind: 'usage.updated',
          threadId: this.threadId,
          turnId: targetTurn,
          usage: mapResultUsage(msg.usage, msg.modelUsage),
        })
      }
    }

    // A captured interrupt produced `subtype: 'success'`,
    // `terminal_reason: 'completed'`, `is_error: false` — so the result frame
    // CANNOT classify the ending, and reading it naively would file every
    // stopped turn as a success. Only the party that called `interrupt()`
    // knows, which is why the status is carried in from `markInterrupted`.
    const interrupted = turnId ? this.#state.interruptedTurns.has(turnId) : false
    const status = interrupted ? 'interrupted' : msg?.is_error ? 'failed' : 'completed'
    const error =
      !interrupted && msg?.is_error
        ? String(msg?.result || msg?.errors?.join('\n') || '代理执行失败，未返回具体原因。')
        : undefined
    this.finish(status, error, turnId ?? undefined)
  }
}
