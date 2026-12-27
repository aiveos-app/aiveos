/**
 * Summary builders, session-file locator, slash-command extraction, and live
 * state replay for `ClaudeProvider`.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { SessionSummary } from '@aiveos/protocol'
import { liveReplayTail } from '../providers/page.js'
import { approvalPayload } from './approvalFlow.js'
import { ATTENTION, effectivePermissionMode, type ClaudeContext, type LiveSession } from './liveState.js'
import { asPermissionMode, permissionOptionsFor } from './permission.js'
import { claudeConfigDir } from './runtime.js'
import { UUID_RE } from './transcript.js'

/**
 * Locate the CLI's JSONL transcript for a session.
 *
 * The SDK exposes no "where is this file" call — `getSessionMessages` takes
 * only an id — so the tail path has to find the file the same way the SDK
 * does: under `<config>/projects/<project>/<id>.jsonl`. The project directory
 * names are the CLI's mangled cwd, which is why every project is searched
 * rather than deriving the name ourselves (and why `dir` is never passed to
 * the SDK either).
 *
 * Null means "not a local session file" (a session store, an id we do not
 * recognise, or a path that has gone away). The caller then falls back to
 * the SDK — which answers, but only with the current post-compaction
 * segment. That is a degraded transcript, not an equivalent one.
 */
export async function locateSessionFile(
  ctx: ClaudeContext,
  sessionId: string,
): Promise<{ file: string; size: number } | null> {
  // Ids reach here from a URL. Checking the UUID shape is what keeps a
  // `../` id from turning the tail reader into an arbitrary-file reader.
  if (!UUID_RE.test(sessionId)) return null

  const cached = ctx.sessionFiles.get(sessionId)
  if (cached) {
    try {
      const stat = await fs.promises.stat(cached)
      if (stat.isFile()) return { file: cached, size: stat.size }
    } catch {
      // Removed or moved; fall through and search again.
    }
    ctx.sessionFiles.delete(sessionId)
  }

  const projects = path.join(claudeConfigDir(), 'projects')
  let names: string[]
  try {
    names = await fs.promises.readdir(projects)
  } catch {
    return null
  }
  const candidates = await Promise.all(
    names.map(async (name) => {
      const file = path.join(projects, name, `${sessionId}.jsonl`)
      try {
        const stat = await fs.promises.stat(file)
        return stat.isFile() ? { file, size: stat.size, mtimeMs: stat.mtimeMs } : null
      } catch {
        // Not in this project directory.
        return null
      }
    }),
  )
  let best: { file: string; size: number; mtimeMs: number } | null = null
  for (const candidate of candidates) {
    if (candidate && (!best || candidate.mtimeMs > best.mtimeMs)) best = candidate
  }
  if (!best) return null
  ctx.sessionFiles.set(sessionId, best.file)
  return { file: best.file, size: best.size }
}

/**
 * How a session is filed in the list, shaped for a `SessionSummary`.
 *
 * Both fields come from `sessionPrefs.ts` here, unlike Codex where only
 * `pinned` does: this backend has nowhere else to put an archive. Omitted
 * rather than written as `false` — an absent field already means "not
 * archived, not pinned" to every consumer, and these ride on every row of
 * every listing (see `SessionSummary.archived`).
 *
 * Read on every summary, including the live ones, because this is the only
 * source: a session pinned on the phone and then reopened has no other way to
 * report it, and a summary built without it is what makes a pin look like it
 * silently did nothing.
 */
export function filedAs(ctx: ClaudeContext, sessionId: string): Pick<SessionSummary, 'archived' | 'pinned'> {
  const stored = ctx.prefs.get(sessionId)
  if (!stored) return {}
  const out: Pick<SessionSummary, 'archived' | 'pinned'> = {}
  if (stored.archived) out.archived = true
  if (stored.pinned) out.pinned = true
  return out
}

export function summaryFromInfo(ctx: ClaudeContext, info: any): SessionSummary {
  const live = ctx.sessions.get(info.sessionId)
  // A session that is not live — the list, or anything after a restart — has
  // no in-process state at all, so its model and effort come from the prefs
  // file. This is the branch that used to report `model: null` unconditionally
  // and made every reopened session look like it had never been configured.
  const remembered = ctx.prefs.get(info.sessionId)
  return {
    // `customTitle` is the user's /rename; `summary` is the auto-generated
    // one, which is a far better list label than "Untitled".
    id: info.sessionId,
    provider: ctx.id,
    title: info.customTitle ?? info.summary ?? info.firstPrompt?.slice(0, 60) ?? 'Untitled',
    preview: info.firstPrompt ?? '',
    cwd: info.cwd ?? '',
    projectId: info.cwd ?? null,
    status: live?.status ?? 'idle',
    model: live?.model ?? remembered?.model ?? null,
    contextWindow:
      live?.contextWindow ??
      (remembered?.contextModel === (live?.model ?? remembered?.model) ? remembered?.contextWindow : undefined) ??
      ctx.profileContextWindow(live?.model ?? remembered?.model),
    reasoningEffort: live?.effort ?? remembered?.effort ?? null,
    // All three fall back the same way: live state first, then what this
    // session was last told, then the default. The permission pair matters
    // most here — it is what seeds the phone's picker, and getting it wrong
    // is what silently downgraded a session on its next message.
    ...permissionOptionsFor(
      effectivePermissionMode(asPermissionMode(live?.permissionMode ?? remembered?.permissionMode)),
    ),
    permissionModes: ctx.permissionModes(),
    createdAt: info.createdAt ?? info.lastModified ?? Date.now(),
    updatedAt: info.lastModified ?? Date.now(),
    needsAttention: ATTENTION.includes(live?.status ?? 'idle'),
    ...filedAs(ctx, info.sessionId),
  }
}

export function summaryFromLive(ctx: ClaudeContext, live: LiveSession): SessionSummary {
  return {
    id: live.id,
    provider: ctx.id,
    title: live.title ?? 'New session',
    preview: '',
    cwd: live.cwd,
    projectId: live.cwd,
    status: live.status,
    model: live.model,
    contextWindow: live.contextWindow ?? ctx.profileContextWindow(live.model),
    reasoningEffort: live.effort,
    ...permissionOptionsFor(live.permissionMode),
    permissionModes: ctx.permissionModes(),
    createdAt: live.createdAt,
    updatedAt: live.updatedAt,
    needsAttention: ATTENTION.includes(live.status),
    ...filedAs(ctx, live.id),
  }
}

/**
 * Re-emit what a freshly connected client needs to render the live turn.
 *
 * Emitted as ordinary events rather than a bespoke "snapshot" message so the
 * client's existing reducer handles it: `store.applyEvent` is idempotent for
 * every kind below, and approvals are keyed by requestId, so replaying them
 * to a client that already has them changes nothing.
 */
export function replayLiveState(ctx: ClaudeContext, session: LiveSession): void {
  for (const approval of session.approvals.values()) {
    ctx.emitEvent({
      kind: 'approval.requested',
      approval: approvalPayload(approval),
    })
  }

  // Before the early return: the command list belongs to the session, not to
  // a running turn, and a page that reloads while the session is idle is
  // exactly the case that would otherwise lose the composer's menu.
  if (session.commands.length) {
    ctx.emitEvent({ kind: 'commands.updated', threadId: session.id, commands: session.commands })
  }

  if (!session.run) return
  const turnId = session.run.turnId
  ctx.emitEvent({ kind: 'turn.started', threadId: session.id, turnId })
  ctx.emitEvent({ kind: 'session.status', threadId: session.id, status: session.status })
  for (const item of liveReplayTail(session.mapper.itemsForTurn(turnId))) {
    ctx.emitEvent({ kind: 'item.completed', threadId: session.id, turnId, item })
  }
  if (session.mapper.retryNotice) ctx.emitEvent(session.mapper.retryNotice)
}

/**
 * Take the composer menu's contents off the `system:init` frame.
 *
 * `terminal_slash_commands` are subtracted and the SDK is explicit about why:
 * they are "bound to the local terminal (e.g. exit, statusline). Phone/remote
 * UIs should hide these from command menus". Measured here, that is
 * `doctor`, `color` and `reload-plugins` out of 46 — small, but it is the
 * difference between offering the phone a command that only makes sense on a
 * keyboard and not.
 *
 * Emitted on every init frame rather than only when the list changed: the
 * comparison would be against a list that is identical in the common case, and
 * a client that connected between two turns has nothing to compare against.
 */
export function noteCommands(ctx: ClaudeContext, session: LiveSession, init: any): void {
  const all: unknown = init?.slash_commands
  if (!Array.isArray(all)) return
  const terminal = new Set(Array.isArray(init?.terminal_slash_commands) ? init.terminal_slash_commands : [])
  const commands = all.filter((c): c is string => typeof c === 'string' && !terminal.has(c))
  session.commands = commands
  ctx.emitEvent({ kind: 'commands.updated', threadId: session.id, commands })
}
