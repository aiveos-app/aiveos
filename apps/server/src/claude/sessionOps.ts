/**
 * Session CRUD, listing, resume, and branching operations for `ClaudeProvider`.
 */
import { randomUUID } from 'node:crypto'
import {
  deleteSession as sdkDeleteSession,
  forkSession as sdkForkSession,
  getSessionInfo,
  getSessionMessages,
  listSessions as sdkListSessions,
  renameSession as sdkRenameSession,
} from '@anthropic-ai/claude-agent-sdk'
import type { SessionSummary } from '@aiveos/protocol'
import type { CreateSessionOptions, ListSessionsOptions } from '../providers/types.js'
import { settleApprovals } from './approvalFlow.js'
import { effectivePermissionMode, type ClaudeContext, type LiveSession } from './liveState.js'
import { asPermissionMode, needsDangerousAck, permissionModeFor } from './permission.js'
import { normalizePath } from './runtime.js'
import { locateSessionFile, replayLiveState, summaryFromInfo, summaryFromLive } from './summaryHelpers.js'
import { isUserPrompt, readTranscriptMessages, UUID_RE } from './transcript.js'

/**
 * Every session the CLI knows about, across all project directories.
 *
 * `dir` is deliberately NOT passed to `listSessions`/`getSessionMessages`:
 * measured on this machine, supplying it returns zero rows even for a
 * session that plainly exists, because the project key is derived from the
 * CLI's own (8.3 short) view of the path and neither the short nor the
 * expanded spelling matches. Omitting it searches all projects — a few
 * directories, so the cost is irrelevant next to being wrong.
 */
export async function listClaudeSessions(
  ctx: ClaudeContext,
  opts: ListSessionsOptions = {},
): Promise<SessionSummary[]> {
  const wanted = opts.cwd ? normalizePath(opts.cwd) : null
  // Folded once, not per row: `toLowerCase()` on the needle inside the loop
  // would allocate for every session in the list.
  const needle = opts.search?.trim().toLowerCase() ?? ''
  const cap = opts.limit ?? 50

  // `limit` is pushed down to the SDK, but only as a page size: the filters
  // below (cwd / search / archived) run AFTER the SDK has sorted by mtime, so
  // a page can contain fewer usable rows than it has entries. Asking for all
  // sessions instead was measured at 327 ms for 3,000 transcripts versus
  // 26 ms for a `limit`-ed page — the SDK opens the head and tail of every
  // file it is asked about, and the page path stops after enough rows.
  //
  // Doubling, not a fixed over-fetch: the first page is enough for the
  // unfiltered list (the common case), while a search matching a minority of
  // old sessions still ends up scanning everything — but only the sessions
  // before its last hit, and only when the user asked for that search.
  let page = Math.max(cap * 2, 100)
  for (;;) {
    const infos = await sdkListSessions({ limit: page })
    const rows: SessionSummary[] = []
    for (const info of infos) {
      if (wanted && normalizePath(info.cwd ?? '') !== wanted) continue
      // Summaries are built before the filters, not after, because two of the
      // three things being filtered on — `archived` and `pinned` — live in the
      // prefs file and only reach a summary through `summaryFromInfo`.
      const summary = summaryFromInfo(ctx, info)
      // Arguably the one place this provider and Codex differ observably:
      // archiving here is a flag we keep ourselves, so the filter is ours too,
      // while Codex asks the app-server for the archive. Same contract either
      // way — the caller gets the archived set, or everything else.
      if (Boolean(summary.archived) !== Boolean(opts.archived)) continue
      // Matched against the title the row actually shows, so a hit is a hit on
      // something the user can see. Not the transcript: nothing here has been
      // read into memory, and the SDK has no search parameter to push it down
      // to. See `ListSessionsOptions.search`.
      if (needle && !summary.title.toLowerCase().includes(needle)) continue
      rows.push(summary)
      // The cap is on rows RETURNED, so it is applied last — a limit applied
      // before the filters above would silently return short pages whenever a
      // search matched a minority of sessions.
      if (rows.length >= cap) break
    }
    // A page shorter than asked for means the SDK ran out of sessions; no
    // larger page can add rows the filters would accept.
    if (rows.length >= cap || infos.length < page) return rows.slice(0, cap)
    page *= 2
  }
}

export async function getClaudeSession(ctx: ClaudeContext, sessionId: string): Promise<SessionSummary | null> {
  const live = ctx.sessions.get(sessionId)
  if (live) return summaryFromLive(ctx, live)
  const info = await getSessionInfo(sessionId)
  return info ? summaryFromInfo(ctx, info) : null
}

/**
 * Mint a session locally.
 *
 * Nothing is spawned here: the UUID becomes the CLI's session id on the first
 * turn, via `options.sessionId`. That is what keeps the "one subprocess per
 * turn" model from costing us a stable identity to route events by.
 */
export async function createClaudeSession(ctx: ClaudeContext, opts: CreateSessionOptions): Promise<SessionSummary> {
  const id = randomUUID()
  const now = Date.now()
  const live: LiveSession = {
    id,
    cwd: opts.cwd,
    title: null,
    model: opts.model ?? ctx.connection?.()?.model ?? null,
    contextWindow: ctx.profileContextWindow(opts.model ?? ctx.connection?.()?.model),
    // Creation has no effort picker; the first turn's composer supplies one.
    effort: null,
    permissionMode: effectivePermissionMode(permissionModeFor(opts.sandbox, opts.approvalPolicy)),
    createdAt: now,
    updatedAt: now,
    status: 'idle',
    mapper: ctx.makeMapper(id),
    run: null,
    draining: new Map(),
    lastTurn: null,
    pending: [],
    approvals: new Map(),
    started: false,
    sawInit: false,
    commands: [],
  }
  ctx.sessions.set(id, live)
  return summaryFromLive(ctx, live)
}

/**
 * Attach to a session, or report on one already attached.
 *
 * In Codex this re-established a server-side subscription, so it was a real
 * operation. Here it is cheap and idempotent: sessions must be resumed by
 * `options.resume` on the NEXT turn, and a turn already in flight keeps
 * running regardless. Its real job is the reload case — when a turn is live,
 * replay `turn.started`, the status, and the latest page of items, so a client that
 * just reconnected renders the running turn instead of an empty transcript
 * with no stop button.
 */
export async function resumeClaudeSession(ctx: ClaudeContext, sessionId: string): Promise<SessionSummary | null> {
  const existing = ctx.sessions.get(sessionId)
  if (existing) {
    replayLiveState(ctx, existing)
    return summaryFromLive(ctx, existing)
  }

  const info = await getSessionInfo(sessionId)
  if (!info) return null
  const now = Date.now()
  const remembered = ctx.prefs.get(sessionId)
  const live: LiveSession = {
    id: sessionId,
    cwd: info.cwd ?? ctx.roots[0] ?? process.cwd(),
    title: info.customTitle ?? info.summary ?? null,
    // Read back from the prefs file, not reset. `resume` runs the next turn
    // on whatever this session was last driven with; losing that here was
    // why a restart put every session back on the CLI's default model.
    model: remembered?.model ?? null,
    contextWindow:
      remembered?.contextModel === remembered?.model
        ? remembered?.contextWindow
        : ctx.profileContextWindow(remembered?.model),
    effort: remembered?.effort ?? null,
    // Restored for the same reason the two above are, and it is the one that
    // was reported as a bug: a session set to 完全访问 came back on the
    // default pair, so the next message the phone sent downgraded it and the
    // approval sheets returned.
    permissionMode: effectivePermissionMode(asPermissionMode(remembered?.permissionMode)),
    createdAt: info.createdAt ?? now,
    updatedAt: info.lastModified ?? now,
    status: 'idle',
    mapper: ctx.makeMapper(sessionId),
    run: null,
    draining: new Map(),
    lastTurn: null,
    pending: [],
    approvals: new Map(),
    // The session already exists on disk, so the next turn must RESUME it.
    // Naming it again via `sessionId` would start a second, empty session
    // under an id that is already taken.
    started: true,
    sawInit: false,
    commands: [],
  }
  ctx.sessions.set(sessionId, live)
  // Logged here and not in the summary builders: those also run for every
  // entry of every session list, and a line per row would be noise. This is
  // the one moment a session actually attaches, so it is the one moment the
  // restore is worth recording. See `sessionPrefs.ts` for why the permission
  // mode is remembered at all, and why the phone still shows it.
  if (needsDangerousAck(live.permissionMode)) {
    ctx.notice(`session ${sessionId} resumed with ${live.permissionMode}: unattended tool calls`)
  }
  return summaryFromLive(ctx, live)
}

export async function forkClaudeSessionFromTurn(
  ctx: ClaudeContext,
  sessionId: string,
  turnId: string,
  title: string,
): Promise<SessionSummary> {
  const prefix = 'claude:turn:'
  const startUuid = turnId.startsWith(prefix) ? turnId.slice(prefix.length) : ''
  const live = ctx.sessions.get(sessionId)
  const last = live?.lastTurn
  if (last?.turnId === turnId && last.status === 'inProgress') {
    throw Object.assign(new Error('请等待本轮结束后再创建分支。'), { statusCode: 409 })
  }
  if (!UUID_RE.test(startUuid)) {
    throw Object.assign(new Error('找不到本轮对话的分支位置。'), { statusCode: 409 })
  }

  const file = await locateSessionFile(ctx, sessionId).catch(() => null)
  const disk = file ? await readTranscriptMessages(file.file, file.size, 1, startUuid).catch(() => null) : null
  const messages = disk?.messages ?? (await getSessionMessages(sessionId))
  const start = messages.findIndex((message) => message.uuid === startUuid)
  const livePrompts = new Set(
    last?.turnId === turnId
      ? live?.mapper
          .itemsForTurn(turnId)
          .filter((item) => item.kind === 'message' && item.role === 'user')
          .map((item) => item.id)
      : undefined,
  )
  let endUuid: string | undefined
  if (start >= 0) {
    for (const message of messages.slice(start)) {
      if (message.uuid !== startUuid && isUserPrompt(message) && !livePrompts.has(`claude:user:${message.uuid}`)) break
      if (!message.parent_tool_use_id && (message.type === 'assistant' || message.type === 'user')) {
        endUuid = message.uuid
      }
    }
  }
  if (!endUuid) throw Object.assign(new Error('找不到本轮对话的分支位置。'), { statusCode: 409 })
  return forkClaudeSession(ctx, sessionId, { upToMessageId: endUuid, title })
}

export async function forkClaudeSession(
  ctx: ClaudeContext,
  sessionId: string,
  branch?: { upToMessageId: string; title: string },
): Promise<SessionSummary> {
  const result = branch ? await sdkForkSession(sessionId, branch) : await sdkForkSession(sessionId)
  // Before the summary below, so the fork reports the model it inherited
  // instead of null. The SDK copies the transcript; it copies no settings.
  ctx.prefs.copy(sessionId, result.sessionId)
  const info = await getSessionInfo(result.sessionId)
  return summaryFromInfo(ctx, {
    sessionId: result.sessionId,
    summary: branch?.title ?? info?.customTitle ?? info?.summary ?? 'Fork',
    lastModified: Date.now(),
    cwd: info?.cwd,
    createdAt: Date.now(),
  })
}

export async function renameClaudeSession(ctx: ClaudeContext, sessionId: string, name: string): Promise<void> {
  await sdkRenameSession(sessionId, name)
  const live = ctx.sessions.get(sessionId)
  if (live) live.title = name
}

export function stopAllClaudeSessions(ctx: ClaudeContext): void {
  for (const session of ctx.sessions.values()) {
    // Settle every outstanding approval first: a `canUseTool` promise that
    // never resolves keeps the CLI's event loop alive and the process will
    // not exit.
    settleApprovals(ctx, session, null, 'The AiveOS server shut down.')
    session.pending.length = 0
    if (session.run) {
      try {
        session.run.query.close()
      } catch {
        // Already gone.
      }
      session.run = null
    }
    for (const draining of session.draining.values()) {
      try {
        draining.query.close()
      } catch {
        // Already gone.
      }
    }
    session.draining.clear()
    session.mapper.finish('interrupted', 'The AiveOS server shut down.')
  }
}

export async function deleteClaudeSession(ctx: ClaudeContext, sessionId: string): Promise<void> {
  const live = ctx.sessions.get(sessionId)
  if (live) {
    settleApprovals(ctx, live, null, 'The session was deleted.')
    live.pending.length = 0
    if (live.run) {
      try {
        live.run.query.close()
      } catch {
        // Already gone.
      }
      live.run = null
    }
    for (const draining of live.draining.values()) {
      try {
        draining.query.close()
      } catch {
        // Already gone.
      }
    }
    live.draining.clear()
  }
  ctx.sessions.delete(sessionId)
  ctx.sessionFiles.delete(sessionId)
  ctx.prefs.forget(sessionId)
  // The on-disk session may not exist yet — a session created but never
  // messaged has no JSONL. That is not an error the user needs to see.
  try {
    await sdkDeleteSession(sessionId)
  } catch (err) {
    if (!/not found|no such file|ENOENT/i.test((err as Error).message)) throw err
  }
}
