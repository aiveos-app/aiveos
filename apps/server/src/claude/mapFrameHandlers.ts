/**
 * Frame handlers for `ClaudeEventMapper`: system, stream_event, assistant, and
 * user (tool_result) messages.
 */
import type { AgentItem } from '@aiveos/protocol'
import type { ClaudeMapperState } from './mapState.js'
import { applyToolResult, mapTaskStatus, mapToolItem, planFromTodos, toolResultText } from './mapUtils.js'
import { retryDetails } from './retry.js'

/**
 * Items the SDK delivers about its own machinery rather than the user's work.
 * `system:thinking_tokens` alone fires once per estimated thinking token (618
 * in a single captured turn), so mapping it would drown the socket.
 */
const IGNORED_SYSTEM_SUBTYPES = new Set([
  'thinking_tokens',
  'status',
  'task_started',
  'task_updated',
  'task_notification',
  'task_progress',
])

// ----------------------------------------------------------- system frames

export function handleSystemFrame(state: ClaudeMapperState, msg: any): void {
  const subtype = msg?.subtype
  // `system:init` is deliberately not turned into an event. It is the only
  // proof the subprocess came up and authenticated, but that is a fact the
  // PROVIDER needs (for `probe()`), not something the phone should render.
  if (subtype === 'init') return
  const retry = retryDetails(msg)
  if (retry && state.turn) {
    const previous = state.itemsForTurn(state.turn.turnId).find((item) => item.kind === 'retry')
    const item: Extract<AgentItem, { kind: 'retry' }> = {
      kind: 'retry',
      id: previous?.id ?? `claude:retry:${msg.uuid ?? state.turn.turnId}`,
      attempts: [...(previous?.kind === 'retry' ? previous.attempts : []), retry],
    }
    state.track(item, state.turn.turnId)
    state.emit({ kind: 'item.updated', threadId: state.threadId, turnId: state.turn.turnId, item })
    state.retryNotice = {
      kind: 'error',
      threadId: state.threadId,
      turnId: state.turn.turnId,
      message: retry.message,
      willRetry: true,
      retryAttempt: retry.attempt,
      maxRetries: retry.maxRetries,
      retryInMs: retry.delayMs,
    }
    state.emit(state.retryNotice)
    return
  }
  // Compaction, on the other hand, is exactly the kind of thing the phone has
  // to render: nothing else in the transcript marks it, so a session that has
  // just lost most of its context looks identical to one that has not.
  if (subtype === 'compact_boundary') {
    noteCompaction(state, msg)
    return
  }
  if (IGNORED_SYSTEM_SUBTYPES.has(subtype)) {
    handleTaskLifecycle(state, msg)
    return
  }
}

/**
 * A card for "older turns were replaced by a summary".
 *
 * Files against the turn that is running, because that is where the CLI
 * reports it (auto-compaction happens inside a turn) — and if no turn is
 * open there is nothing to attach it to, so it is dropped rather than
 * invented into a turn of its own.
 */
function noteCompaction(state: ClaudeMapperState, msg: any): void {
  const turn = state.turn
  if (!turn) return
  const meta = msg?.compact_metadata
  // The boundary's own uuid, when the frame carries one, is the same id the
  // replay derives from the JSONL entry. A boundary that is both written
  // before `sliceAt` and delivered live is then one item on the phone
  // instead of two. Frames without a uuid keep the opaque id.
  const id = typeof msg?.uuid === 'string' ? `claude:compaction:${msg.uuid}` : state.newId()
  const trigger = meta?.trigger === 'manual' || meta?.trigger === 'auto' ? meta.trigger : undefined
  const item: AgentItem = {
    kind: 'compaction',
    id,
    status: 'done',
    // Omitted rather than defaulted: `post_tokens` is absent on some
    // compactions, and a 0 there would read as "everything was dropped".
    ...(trigger ? { trigger } : {}),
    ...(typeof meta?.pre_tokens === 'number' ? { preTokens: meta.pre_tokens } : {}),
    ...(typeof meta?.post_tokens === 'number' ? { postTokens: meta.post_tokens } : {}),
  }
  state.track(item, turn.turnId)
  state.emit({ kind: 'item.completed', threadId: state.threadId, turnId: turn.turnId, item })
}

/**
 * Subagent progress. `task_progress` carries `usage.tool_uses`, so the child
 * count is read rather than counted, and `tool_use_id` points straight at the
 * Task card it belongs to.
 */
function handleTaskLifecycle(state: ClaudeMapperState, msg: any): void {
  const toolUseId = msg?.tool_use_id
  if (!toolUseId) return
  const item = state.pendingTools.get(toolUseId)
  if (!item || item.kind !== 'tool') return

  if (msg.subtype === 'task_started') {
    state.updateItem({
      ...item,
      subagentType: item.subagentType ?? msg.subagent_type ?? null,
    })
    return
  }

  if (msg.subtype === 'task_progress') {
    const count = msg?.usage?.tool_uses
    state.updateItem({
      ...item,
      childCount: typeof count === 'number' ? count : item.childCount,
    })
    return
  }

  if (msg.subtype === 'task_notification' || msg.subtype === 'task_updated') {
    const status = msg.subtype === 'task_notification' ? msg.status : msg?.patch?.status
    // The tool_result that follows carries the real output; this only makes
    // the card stop spinning if that result never arrives.
    if (status && status !== 'running') {
      state.updateItem({ ...item, status: mapTaskStatus(status) })
    }
  }
}

// ----------------------------------------------------------- stream events

export function handleStreamEventFrame(state: ClaudeMapperState, msg: any): void {
  if (!state.turn) return
  const ev = msg?.event
  if (!ev) return

  switch (ev.type) {
    case 'message_start': {
      state.currentMessageId = ev.message?.id ?? null
      if (state.currentMessageId && !state.blocks.has(state.currentMessageId)) {
        state.blocks.set(state.currentMessageId, new Map())
      }
      return
    }

    case 'content_block_start': {
      const messageId = state.currentMessageId
      if (!messageId) return
      const index = ev.index ?? 0
      const cb = ev.content_block ?? {}

      if (cb.type === 'text' || cb.type === 'thinking') {
        state.blocks.get(messageId)!.set(index, {
          kind: cb.type === 'thinking' ? 'thinking' : 'text',
          itemId: `claude:${cb.type === 'thinking' ? 'reasoning' : 'text'}:${messageId}:${index}`,
          text: '',
          emitted: false,
        })
        return
      }

      if (cb.type === 'tool_use') {
        // `content_block_start` already carries the full id and name, so the
        // card can appear the instant the model commits to the call rather
        // than after its arguments finish streaming. The INPUT is not here
        // yet; the assistant frame that follows completes it.
        state.blocks.get(messageId)!.set(index, {
          kind: 'tool_use',
          itemId: `claude:tool:${cb.id}`,
          text: '',
          toolUseId: cb.id,
          name: cb.name,
          emitted: false,
        })
      }
      return
    }

    case 'content_block_delta': {
      const delta = ev.delta ?? {}
      const block = state.blockAt(ev.index)
      if (!block) return

      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        block.text += delta.text
        state.emit({
          kind: 'delta',
          threadId: state.threadId,
          turnId: state.turn.turnId,
          itemId: block.itemId,
          channel: 'text',
          text: delta.text,
        })
        return
      }

      if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        block.text += delta.thinking
        state.emit({
          kind: 'delta',
          threadId: state.threadId,
          turnId: state.turn.turnId,
          itemId: block.itemId,
          channel: 'reasoning',
          text: delta.thinking,
        })
        return
      }

      // `input_json_delta` and `signature_delta` are deliberately dropped:
      // the assistant frame carries the complete parsed tool input, so
      // reassembling JSON fragments here would only add a way to be wrong.
      return
    }

    case 'content_block_stop': {
      const block = state.blockAt(ev.index)
      if (block) state.completeBlock(block)
      return
    }

    default:
      return
  }
}

// -------------------------------------------------------- assistant frames

export function handleAssistantFrame(state: ClaudeMapperState, msg: any): void {
  if (!state.turn) return
  // Subagent traffic is intentionally not expanded: a 380px column cannot
  // hold a nested transcript. Its Task card shows a child count instead, fed
  // by `task_progress`.
  if (msg.parent_tool_use_id) return

  const content = msg?.message?.content
  if (!Array.isArray(content)) return
  // Synthetic API failures have no stream deltas. They must not go through
  // the normal assistant-text deduplication path below.
  if (msg.isApiErrorMessage || msg.error) {
    const message = content
      .filter((p: any) => p?.type === 'text')
      .map((p: any) => p.text)
      .join('\n')
    const item: AgentItem = {
      kind: 'error',
      id: `claude:error:${msg.uuid ?? msg.message?.id ?? state.turn.turnId}`,
      message: message || 'API request failed',
    }
    state.track(item, state.turn.turnId)
    state.emit({ kind: 'item.completed', threadId: state.threadId, turnId: state.turn.turnId, item })
    return
  }
  const messageId = msg?.message?.id ?? state.currentMessageId

  for (const part of content) {
    if (part?.type !== 'tool_use') continue

    // Match by tool id, NOT by position. Measured: the CLI emits one
    // assistant frame PER CONTENT BLOCK, so a frame's array position is
    // always 0 while the block's live index may be anything — `get(0)` would
    // name whichever block landed at index 0, not this one. In today's
    // captured ordering that mistake stays harmless (a block's own
    // `content_block_stop` always precedes the next block's assistant frame,
    // so text and reasoning are closed before any wrong marking could reach
    // them), which is exactly why it is worth replacing: correctness should
    // not rest on an unstated ordering invariant that nothing enforces.
    // Tool ids are unique, so this match is exact by construction.
    if (messageId) {
      for (const block of state.blocks.get(messageId)?.values() ?? []) {
        if (block.kind === 'tool_use' && block.toolUseId === part.id) block.emitted = true
      }
    }

    const item = mapToolItem({
      toolUseId: part.id,
      name: String(part.name ?? ''),
      input: part.input,
      status: 'running',
    })
    state.pendingTools.set(part.id, item)
    state.track(item, state.turn.turnId)
    state.emit({
      kind: 'item.started',
      threadId: state.threadId,
      turnId: state.turn.turnId,
      item,
    })

    // TODO items also drive the structured plan panel, which is separate
    // from the transcript card.
    if (part.name === 'TodoWrite') {
      state.emit({
        kind: 'plan.updated',
        threadId: state.threadId,
        turnId: state.turn.turnId,
        plan: planFromTodos(part.input),
      })
    }
  }
}

// ------------------------------------------------------------- tool results

export function handleUserFrame(state: ClaudeMapperState, msg: any): void {
  if (!state.turn) return

  // Text parts on `user` messages are ignored outright. The CLI injects
  // system-reminders and echoes a subagent's own prompt onto the main thread
  // (captured verbatim), so honouring them would put words in the user's
  // mouth. We already emitted the real user bubble in `beginTurn`.
  if (msg.parent_tool_use_id) return

  const content = msg?.message?.content
  if (!Array.isArray(content)) return

  for (const part of content) {
    if (part?.type !== 'tool_result') continue
    const toolUseId = part.tool_use_id
    const item = state.pendingTools.get(toolUseId)
    if (!item) continue
    state.pendingTools.delete(toolUseId)

    const text = toolResultText(part.content)
    const isError = Boolean(part.is_error)
    const merged = applyToolResult(item, msg?.tool_use_result, text, isError)
    state.track(merged, state.turn.turnId)
    state.emit({
      kind: 'item.completed',
      threadId: state.threadId,
      turnId: state.turn.turnId,
      item: merged,
    })
  }
}
