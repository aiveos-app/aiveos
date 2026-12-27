import path from 'node:path'
import type { SessionInfo } from '@agentclientprotocol/sdk'
import type { SessionSummary } from '@aiveos/protocol'
import { SessionNotFoundError, type ListSessionsOptions } from '../providers/types.js'
import { getAgyClient } from './agRuntime.js'
import {
  type AcpClient,
  type AgState,
  authRequired,
  isAllowedSession,
  MAX_KNOWN_SESSIONS,
  publicId,
  workspacePath,
} from './agTypes.js'
import { AntigravityCliUnavailableError, deadline } from './connection.js'

function boundMetadata(state: AgState): void {
  if (state.known.size > MAX_KNOWN_SESSIONS) {
    for (const id of state.known.keys()) {
      if (state.known.size <= MAX_KNOWN_SESSIONS) break
      if (state.opened.has(id) || state.loading.has(id) || state.closing.has(id)) continue
      state.known.delete(id)
      state.revisions.delete(id)
    }
  }
  if (state.revisions.size > MAX_KNOWN_SESSIONS) {
    for (const id of state.revisions.keys()) {
      if (state.revisions.size <= MAX_KNOWN_SESSIONS) break
      if (state.opened.has(id) || state.known.has(id)) continue
      state.revisions.delete(id)
    }
  }
}

export function rememberSession(state: AgState, info: SessionInfo, client: AcpClient, created = false): SessionSummary {
  const id = publicId(info.sessionId)
  let summary = state.known.get(id)
  const time = Date.parse(info.updatedAt ?? '') || (created ? Date.now() : 0)
  const prefs = state.prefs.get(id)
  if (!summary) {
    summary = {
      id,
      provider: state.id,
      title: '',
      preview: '',
      cwd: workspacePath(info.cwd),
      createdAt: time,
      updatedAt: time,
      needsAttention: false,
      status: 'idle',
      sandbox: prefs?.approvalPolicy === 'never' ? 'danger-full-access' : 'workspace-write',
      approvalPolicy: prefs?.approvalPolicy ?? 'on-request',
      canDelete: Boolean(client.info.agentCapabilities?.sessionCapabilities?.delete),
      ...(prefs?.pinned ? { pinned: true } : {}),
      ...(prefs?.archived ? { archived: true } : {}),
    }
    state.known.set(id, summary)
    boundMetadata(state)
  }
  if (info.updatedAt) {
    state.revisions.set(id, info.updatedAt)
    const open = state.opened.get(id)
    if (open && open.revision !== info.updatedAt) {
      // The native list also reports revisions written by our own prompts
      // (including delayed post-turn title/WAL flushes). Only a newer
      // external revision outside that settle window requires reloading.
      const ownPostTurnFlush = Boolean(open.finishedAt && time - open.finishedAt <= 5_000)
      if (!open.starting && !open.history.live && time > summary.updatedAt && !ownPostTurnFlush) open.stale = true
      else if (!open.stale) open.revision = info.updatedAt
    }
  }
  summary.title = prefs?.title ?? (info.title || summary.title)
  summary.updatedAt = Math.max(summary.updatedAt, time)
  return summary
}

export async function discoverSessions(
  state: AgState,
  cwd: string | undefined,
  visit: (summary: SessionSummary) => boolean,
): Promise<void> {
  const client = await getAgyClient(state)
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await client.connection.agent.request('session/list', { ...(cwd ? { cwd } : {}), cursor }, deadline())
    for (const info of page.sessions) {
      if (isAllowedSession(state, info) && visit(rememberSession(state, info, client))) return
    }
    cursor = page.nextCursor ?? undefined
    if (cursor && seen.has(cursor)) throw new Error('Antigravity 返回了重复的会话列表游标。')
    if (cursor) seen.add(cursor)
  } while (cursor)
}

export async function listAgySessions(state: AgState, opts: ListSessionsOptions = {}): Promise<SessionSummary[]> {
  const found = new Map<string, SessionSummary>()
  const search = opts.search?.trim().toLowerCase()
  const include = (summary: SessionSummary) => {
    if (
      Boolean(summary.archived) === Boolean(opts.archived) &&
      (!opts.cwd || path.relative(opts.cwd, summary.cwd) === '') &&
      (!search || summary.title.toLowerCase().includes(search))
    )
      found.set(summary.id, summary)
  }
  // A new conversation may not appear in the native list until its first prompt.
  for (const open of state.opened.values()) {
    if (open.history.live || !state.revisions.has(open.summary.id)) include(open.summary)
  }
  try {
    await discoverSessions(state, opts.cwd, (summary) => {
      include(summary)
      return false
    })
  } catch (err) {
    if (!(err instanceof AntigravityCliUnavailableError) && !authRequired(err)) throw err
  }
  return [...found.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, opts.limit)
}

export async function getAgySession(state: AgState, id: string): Promise<SessionSummary | null> {
  if (!id.startsWith('agy:')) return null
  if (!state.known.has(id)) await discoverSessions(state, undefined, (s) => s.id === id)
  return state.known.get(id) ?? null
}

export async function renameAgySession(state: AgState, id: string, name: string): Promise<void> {
  const summary = await getAgySession(state, id)
  if (!summary) throw new SessionNotFoundError(id)
  state.prefs.set(id, { title: name })
  summary.title = name
  state.emit({ kind: 'thread.title', threadId: id, title: name })
}

export async function archiveAgySession(state: AgState, id: string, archived = true): Promise<void> {
  const summary = await getAgySession(state, id)
  if (!summary) throw new SessionNotFoundError(id)
  state.prefs.set(id, { archived })
  summary.archived = archived
}

export async function pinAgySession(state: AgState, id: string, pinned: boolean): Promise<void> {
  const summary = await getAgySession(state, id)
  if (!summary) throw new SessionNotFoundError(id)
  state.prefs.set(id, { pinned })
  summary.pinned = pinned
}
