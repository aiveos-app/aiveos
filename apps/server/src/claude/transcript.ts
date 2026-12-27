/**
 * Claude transcript turn synthesis and public transcript helpers.
 *
 * Ordering lives in `transcriptOrder.ts` and the JSONL backward tail reader
 * lives in `transcriptReader.ts`; both are re-exported here so callers only
 * need one entry point.
 */
import type { AgentItem, TranscriptTurn } from '@aiveos/protocol'
import { MAX_PER_MESSAGE, type ImageStore } from '../images/store.js'
import { applyToolResult, mapToolItem, toolResultText } from './mapUtils.js'
import { retryDetails } from './retry.js'

export { isUserPrompt, orderTranscript, UUID_RE } from './transcriptOrder.js'
export { readTranscriptMessages } from './transcriptReader.js'

// -------------------------------------------------------- history -> turns

/**
 * The image blocks of a stored user prompt, resolved to store tokens.
 *
 * The JSONL keeps them as base64 with the mime beside it — the same shape
 * `toSdkContent` sends, read back:
 *
 *   {"type":"image","source":{"type":"base64","media_type":"image/png","data":"…"}}
 *
 * Rebuilt into a data URL here and handed to the store unchanged. The bytes are
 * never re-encoded: what the agent recorded is what the phone displays.
 */
function imagesFromBlocks(content: any[], store: ImageStore): string[] {
  const tokens: string[] = []
  for (const part of content) {
    if (part?.type !== 'image' || tokens.length >= MAX_PER_MESSAGE) continue
    const source = part.source
    if (source?.type !== 'base64' || typeof source.data !== 'string' || typeof source.media_type !== 'string') {
      continue
    }
    const token = store.put(`data:${source.media_type};base64,${source.data}`)
    if (token) tokens.push(token)
  }
  return tokens
}

/**
 * The compaction divider for a stored boundary.
 *
 * The JSONL writes `compactMetadata` in camelCase; live SDK frames use
 * `compact_metadata` with snake_case. Both vocabularies are accepted so this
 * stays the one shape whichever source produced the entry. Missing fields are
 * omitted rather than defaulted — `postTokens: 0` would read as "everything
 * was dropped", the same reason the live mapper omits it.
 */
function compactionItem(message: any): AgentItem {
  const meta = message?.compactMetadata ?? message?.compact_metadata ?? {}
  const trigger = meta?.trigger === 'manual' || meta?.trigger === 'auto' ? meta.trigger : undefined
  const pre = meta?.preTokens ?? meta?.pre_tokens
  const post = meta?.postTokens ?? meta?.post_tokens
  const item: AgentItem = {
    kind: 'compaction',
    id: `claude:compaction:${message.uuid}`,
    status: 'done',
    ...(trigger ? { trigger } : {}),
    ...(typeof pre === 'number' ? { preTokens: pre } : {}),
    ...(typeof post === 'number' ? { postTokens: post } : {}),
  }
  return item
}

/**
 * The stored frame's wall clock, in milliseconds.
 *
 * The JSONL writes an ISO string (`timestamp`); tolerate a number too, since
 * that is what the live side has. Anything unreadable is null rather than
 * "now": a turn with no timestamp must render without one, not with the time
 * the transcript happened to be read.
 */
function timestampOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string' || value.length === 0) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function frameItemId(kind: 'text' | 'reasoning', uuid: string, ordinal: number): string {
  const id = `claude:${kind}:${uuid}`
  return ordinal === 0 ? id : `${id}:${ordinal}`
}

/**
 * Synthesise turns from the SDK's flat message list.
 *
 * A turn begins at each real user prompt. Tool results also arrive as `user`
 * messages, so the discriminator is the content block type, not the role —
 * treating a tool result as a prompt would cut every turn into pieces.
 *
 * `sliceAt` drops everything from that user message onward. It is the uuid we
 * stamped on a push that is still running, and it exists because the CLI
 * appends to the JSONL as it goes: mid-turn, the blocks of the live turn are
 * already on disk and would otherwise be rendered twice, once here and once
 * from the live mapper.
 *
 * Item ids deliberately do NOT reproduce the live mapper's
 * `claude:text:{messageId}:{index}`. They cannot: the replay stores each
 * assistant block as its own message with the block at array position 0, so
 * the live index is unrecoverable. Ids only have to be unique within one
 * render, and the two sources never describe the same block at the same time —
 * that is exactly what `sliceAt` guarantees.
 *
 * Stored `compact_boundary` entries arrive as markers between segments (see
 * `readTranscriptMessages`) and become `compaction` items. Their id is derived
 * from the boundary uuid, unlike every other item here, because both the
 * replay and the live stream can name the same boundary.
 */
export function buildTurns(
  messages: any[],
  opts: { sliceAt?: string | null; images?: ImageStore; isSteerInput?: (uuid: string) => boolean } = {},
): TranscriptTurn[] {
  const turns: TranscriptTurn[] = []
  let current: TranscriptTurn | null = null
  /** toolUseId -> index into the current turn's items. */
  let pending = new Map<string, number>()
  /** Dividers that arrived before any turn was open. */
  let pendingCompaction: AgentItem[] = []

  const startTurn = (uuid: string, at: number | null): TranscriptTurn => {
    const turn: TranscriptTurn = {
      id: `claude:turn:${uuid}`,
      status: 'completed',
      items: [],
      ...(at !== null ? { startedAt: at, completedAt: at } : {}),
    }
    turns.push(turn)
    pending = new Map()
    if (pendingCompaction.length > 0) {
      turn.items.push(...pendingCompaction)
      pendingCompaction = []
    }
    return turn
  }

  for (const message of messages) {
    if (opts.sliceAt && message?.uuid === opts.sliceAt) break
    const at = timestampOf(message?.timestamp)

    // Subagent traffic is stored on the main thread but belongs to a nested
    // transcript we do not render; showing it inline would interleave its tool
    // calls with ours under the wrong turn.
    if (message?.parent_tool_use_id) continue

    // A stored compaction boundary. It carries no message content, so it never
    // starts a turn — it belongs to whichever turn is open, matching the live
    // mapper, which files it against the running turn. Before the first prompt
    // it waits for that turn instead of being invented into one of its own.
    if (message?.type === 'system' && message?.subtype === 'compact_boundary') {
      // The id is the boundary's uuid, so a boundary seen both in the replay
      // and on the live stream is deduplicated by the client.
      if (typeof message.uuid === 'string') {
        const item = compactionItem(message)
        if (current) current.items.push(item)
        else pendingCompaction.push(item)
      }
      if (current && at !== null) current.completedAt = at
      continue
    }

    const retry = retryDetails(message)
    if (retry) {
      if (!current) current = startTurn(message.uuid, at)
      else if (at !== null) current.completedAt = at
      const previous = current.items.find((item) => item.kind === 'retry')
      if (previous?.kind === 'retry') previous.attempts.push(retry)
      else current.items.push({ kind: 'retry', id: `claude:retry:${message.uuid ?? current.id}`, attempts: [retry] })
      continue
    }
    const content = message?.message?.content
    // A compact summary arrives as a bare string. Nothing to render, but it
    // must not reset the turn either.
    if (!Array.isArray(content)) continue

    // Text OR image. An image-only message is a real prompt — the composer
    // allows sending a screenshot with no caption — and requiring a text block
    // made those start no turn at all: no bubble, and the image block dropped
    // into whatever turn happened to be open. A tool result is a `user`
    // message too and carries neither, so this still excludes them.
    const isPrompt = message.type === 'user' && content.some((c: any) => c.type === 'text' || c.type === 'image')
    if (isPrompt) {
      if (!current || !opts.isSteerInput?.(message.uuid)) current = startTurn(message.uuid, at)
      else if (at !== null) current.completedAt = at
      const text = content
        .filter((c: any) => c.type === 'text')
        .map((c: any) => c.text)
        .join('\n')
      const images = opts.images ? imagesFromBlocks(content, opts.images) : []
      current.items.push({
        kind: 'message',
        id: `claude:user:${message.uuid}`,
        role: 'user',
        text,
        ...(images.length ? { images } : {}),
        // Each prompt keeps its own time, not just the turn's: after a reload
        // every prompt starts a turn of its own here, and a steered message
        // must still read as the moment it was typed.
        ...(at !== null ? { at } : {}),
      })
      continue
    }

    if (!current) current = startTurn(message.uuid, at)
    // Every frame that reaches here is something this turn did, so its
    // timestamp is the end of the turn's activity so far. The next prompt
    // starts a new turn and never retroactively stretches this one.
    if (at !== null) current.completedAt = at
    if (message.type === 'assistant' && (message.isApiErrorMessage || message.error)) {
      current.status = 'failed'
      current.items.push({
        kind: 'error',
        id: `claude:error:${message.uuid ?? message.message?.id ?? current.id}`,
        message:
          content
            .filter((p: any) => p?.type === 'text')
            .map((p: any) => p.text)
            .join('\n') || 'API request failed',
      })
      continue
    }

    let textParts = 0
    let thoughtParts = 0
    for (const part of content) {
      // Most stored frames have one block. Repeated blocks still need distinct
      // item IDs both for older-page anchors and for the client's merge.
      const id = String(message.uuid)

      if (part?.type === 'text' && message.type === 'assistant') {
        if (!part.text) continue
        current.items.push({
          kind: 'message',
          id: frameItemId('text', id, textParts++),
          role: 'assistant',
          text: part.text,
        })
        continue
      }

      if (part?.type === 'thinking' && message.type === 'assistant') {
        // Often stored with empty text and only its signature — on those the
        // words exist in the live deltas and nowhere else, so omit the card
        // rather than showing a permanently empty "思考过程". Some sessions do
        // keep the text, and those render normally.
        if (!part.thinking) continue
        current.items.push({
          kind: 'reasoning',
          id: frameItemId('reasoning', id, thoughtParts++),
          summary: [],
          content: [part.thinking],
        })
        continue
      }

      if (part?.type === 'tool_use' && message.type === 'assistant') {
        pending.set(part.id, current.items.length)
        current.items.push(
          mapToolItem({
            toolUseId: part.id,
            name: String(part.name ?? ''),
            input: part.input,
            status: 'running',
          }),
        )
        continue
      }

      if (part?.type === 'tool_result') {
        const at = pending.get(part.tool_use_id)
        if (at === undefined) continue
        pending.delete(part.tool_use_id)
        current.items[at] = applyToolResult(
          current.items[at],
          // Replay keeps no structured results — measured: the stored message
          // has no `tool_use_result` field at all, so this is always undefined
          // and `applyToolResult` falls back to the diff built from the input.
          message.tool_use_result,
          toolResultText(part.content),
          Boolean(part.is_error),
        )
      }
    }
  }

  return turns
}
