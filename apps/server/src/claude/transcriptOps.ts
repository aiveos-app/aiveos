/**
 * Transcript pagination and dispatched-turn lookup for `ClaudeProvider`.
 */
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk'
import type { Transcript, TranscriptTurn } from '@aiveos/protocol'
import { transcriptPage, type HistoryEntry, type PageRequest } from '../providers/page.js'
import { dispatchUuid, steerUuidPrefix, type ClaudeContext } from './liveState.js'
import { getClaudeSession } from './sessionOps.js'
import { locateSessionFile } from './summaryHelpers.js'
import { buildTurns, isUserPrompt, readTranscriptMessages } from './transcript.js'

/**
 * Rebuild the conversation as turns.
 *
 * The SDK hands back a flat `SessionMessage[]`; `Transcript` wants turns, so
 * they are synthesised here.
 *
 * The newest turn is taken from live state rather than from disk, and the
 * replay is CUT where it begins (`sliceAt` = the uuid we stamped on its
 * push, which `result.user_message_uuid` was measured to echo back). Two
 * problems are solved by the same cut:
 *
 *  - the CLI appends to the JSONL as the turn runs, so mid-turn the blocks
 *    being streamed are already on disk and would render twice;
 *  - a replayed turn cannot know it was interrupted — a captured interrupt
 *    reported `subtype: 'success'`, `is_error: false` — so the live status is
 *    the only truthful one, and keeping the live copy is how the phone shows
 *    a stopped turn as stopped after a reload.
 *
 * When a turn has never run in this process there is no live state and the
 * replay stands alone, which is the case after a server restart.
 */
export async function getClaudeTranscript(
  ctx: ClaudeContext,
  sessionId: string,
  opts: PageRequest = {},
): Promise<Transcript | null> {
  const session = await getClaudeSession(ctx, sessionId)
  if (!session) return null

  const page = await transcriptPage(sessionId, 'c:', opts, (depth, source, anchor) => {
    const count = opts.targetItems || anchor ? 1 : Math.max(1, opts.limit ?? Infinity)
    return claudeHistory(ctx, sessionId, depth + count, source, anchor)
  })
  return { session, turns: page.turns, nextCursor: page.nextCursor, ...(page.hasMore ? { hasMore: true } : {}) }
}

async function* claudeHistory(
  ctx: ClaudeContext,
  sessionId: string,
  prompts: number,
  source?: string,
  anchor?: string,
): AsyncGenerator<HistoryEntry> {
  const live = ctx.sessions.get(sessionId)
  const last = live?.lastTurn
  const liveItems = last ? live?.mapper.itemsForTurn(last.turnId) : undefined
  const livePrompts = new Set(liveItems?.filter((i) => i.kind === 'message' && i.role === 'user').map((i) => i.id))
  // A new prompt may have moved the anchored turn from live state to disk.
  // Its mapper still owns the original item IDs, including steered inputs.
  const previousLive =
    source === 'live' && anchor && anchor !== last?.turnId ? live?.mapper.itemsForTurn(anchor) : undefined
  const located = await locateSessionFile(ctx, sessionId).catch(() => null)
  if (last) prompts++
  let oldest: string | undefined
  for (;;) {
    // Only the JSONL reader preserves history across compaction boundaries.
    const disk = located ? await readTranscriptMessages(located.file, located.size, prompts).catch(() => null) : null
    const messages = disk?.messages ?? (await getSessionMessages(sessionId))
    // The tail window can start on a steer, with the opening prompt outside it.
    const liveStart = last && messages.find((m) => livePrompts.has(`claude:user:${m.uuid}`))
    const turns = buildTurns(messages, {
      sliceAt: liveStart?.uuid ?? last?.commandUuid,
      images: ctx.images,
    })
    if (last && liveItems) {
      const dividers = new Set(
        turns.flatMap((turn) => turn.items.filter((i) => i.kind === 'compaction').map((i) => i.id)),
      )
      turns.push({
        id: last.turnId,
        status: last.status,
        items: liveItems.filter((i) => !dividers.has(i.id)),
        startedAt: last.startedAt,
        completedAt: last.completedAt,
        durationMs: null,
      })
    }
    let end = oldest === undefined ? turns.length : turns.findIndex((turn) => turn.id === oldest)
    if (end < 0) throw Object.assign(new Error('Claude transcript changed; reopen the session'), { statusCode: 409 })
    while (end > 0) {
      const turn = turns[--end]
      const prior = turn.id === anchor && previousLive?.length
      if (prior) turn.items = previousLive
      oldest = turn.id
      yield {
        turn,
        hasOlder: end > 0 || !!disk?.truncated,
        source: prior || turn.id === last?.turnId ? 'live' : undefined,
      }
    }
    if (!disk?.truncated) return
    prompts *= 2
  }
}

export async function findClaudeDispatchedTurn(
  ctx: ClaudeContext,
  sessionId: string,
  dispatchId: string,
): Promise<{ turnId: string } | null> {
  const uuid = dispatchUuid(sessionId, dispatchId)
  const turnId = `claude:turn:${uuid}`
  if (ctx.acceptedDispatches.has(`${sessionId}:${uuid}`)) return { turnId }
  const located = await locateSessionFile(ctx, sessionId)
  const messages = located
    ? (await readTranscriptMessages(located.file, located.size, 16)).messages
    : await getSessionMessages(sessionId)
  return messages.some((message) => message.uuid === uuid && isUserPrompt(message)) ? { turnId } : null
}

export async function getClaudeDispatchedTranscriptTurn(
  ctx: ClaudeContext,
  sessionId: string,
  dispatchId: string,
  nativeTurnId: string,
): Promise<TranscriptTurn | null> {
  const openingUuid = dispatchUuid(sessionId, dispatchId)
  if (nativeTurnId !== `claude:turn:${openingUuid}`) return null
  if (ctx.sessions.get(sessionId)?.lastTurn?.turnId === nativeTurnId) {
    const transcript = await getClaudeTranscript(ctx, sessionId, { limit: 2 })
    const live = transcript?.turns.find((turn) => turn.id === nativeTurnId)
    if (live) return live
  }

  const located = await locateSessionFile(ctx, sessionId)
  const prefix = steerUuidPrefix(openingUuid)
  const isSteerInput = (uuid: string): boolean => typeof uuid === 'string' && uuid.startsWith(prefix)
  for (let prompts = 16; ; prompts *= 2) {
    const disk = located ? await readTranscriptMessages(located.file, located.size, prompts) : null
    const messages = disk?.messages ?? (await getSessionMessages(sessionId))
    const start = messages.findIndex((message) => message.uuid === openingUuid && isUserPrompt(message))
    if (start === -1) {
      if (disk?.truncated) continue
      return null
    }
    const end = messages.findIndex(
      (message, index) => index > start && isUserPrompt(message) && !isSteerInput(message.uuid),
    )
    const run = messages.slice(start, end === -1 ? undefined : end)
    return buildTurns(run, { images: ctx.images, isSteerInput })[0] ?? null
  }
}
