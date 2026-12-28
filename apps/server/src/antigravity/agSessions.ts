import { RequestError } from '@agentclientprotocol/sdk'
import type { ApprovalPolicy, SessionSummary, Transcript } from '@aiveos/protocol'
import { isBotWorkspacePath } from '../bots/workspace.js'
import { resolveDirectory, workspaceAccessRoots } from '../files/workspace.js'
import { type CreateSessionOptions, SessionNotFoundError } from '../providers/types.js'
import { applySessionControls, configurePermission, configureSessionModel } from './agControls.js'
import { ensureAgyRecovery, getAgyClient, releaseAgyClient } from './agRuntime.js'
import {
  archiveAgySession,
  discoverSessions,
  getAgySession,
  listAgySessions,
  pinAgySession,
  rememberSession,
  renameAgySession,
} from './agSessionStore.js'
import {
  type AcpClient,
  type AgState,
  authRequired,
  clientError,
  historyRevisionOf,
  type LoadOptions,
  loginHint,
  type OpenSession,
  type PageOptions,
  permissionFor,
  toMcpServers,
} from './agTypes.js'
import { closeCli, deadline } from './connection.js'
import { supplierModels } from './modelGateway.js'
import { AgyTranscript } from './transcript.js'

export { archiveAgySession, getAgySession, listAgySessions, pinAgySession, renameAgySession }

function openSession(state: AgState, summary: SessionSummary, client: AcpClient, historyLoaded = false): OpenSession {
  const session: OpenSession = {
    client,
    nativeId: summary.id.slice(4),
    summary,
    options: [],
    commands: [],
    starting: false,
    historyLoaded,
    revision: state.revisions.get(summary.id),
    historyRevision: historyRevisionOf(state, summary.id.slice(4)),
    touched: Date.now(),
    history: new AgyTranscript(summary.id, state.emit, state.images),
  }
  state.opened.set(summary.id, session)
  return session
}

export async function createAgySession(state: AgState, opts: CreateSessionOptions): Promise<SessionSummary> {
  const policy = opts.mcpServer ? 'on-request' : permissionFor(opts)
  const cwd = isBotWorkspacePath(state.opts.stateDir, opts.cwd)
    ? opts.cwd
    : await resolveDirectory(
        workspaceAccessRoots(state.opts.workspaceRoots, state.opts.workspaceMountedAccess),
        opts.cwd,
      )
  const model = opts.model || supplierModels(state.opts.profile?.())[0]
  const client = await getAgyClient(state, model, policy === 'never')
  const mcpServers = toMcpServers(opts.mcpServer)
  let session: OpenSession | undefined
  try {
    const result = await client.connection.agent.request('session/new', { cwd, mcpServers }, deadline(30_000))
    const summary = rememberSession(state, { sessionId: result.sessionId, cwd }, client, true)
    session = openSession(state, summary, client, true)
    applySessionControls(state, session, result)
    await configureSessionModel(state, session, { model })
    await configurePermission(state, session, policy)
    pruneSessions(state, session)
    return summary
  } catch (err) {
    if (session) {
      try {
        await discardSession(state, session)
        state.known.delete(session.summary.id)
      } catch {
        // Keep the owner until a native close succeeds.
        session.stale = true
      }
    }
    if (authRequired(err)) throw clientError(loginHint, 409)
    throw err
  }
}

export async function closeNativeSession(session: OpenSession): Promise<void> {
  const { connection, info } = session.client
  if (connection.signal.aborted) return
  if (!info.agentCapabilities?.sessionCapabilities?.close)
    throw clientError('当前 Antigravity CLI 不支持安全关闭会话，请更新 agy。', 409)
  try {
    await connection.agent.request('session/close', { sessionId: session.nativeId }, deadline())
  } catch (err) {
    if (!(err instanceof RequestError) || err.code !== -32002) throw err
  }
}

async function detachSession(state: AgState, session: OpenSession): Promise<void> {
  const id = session.summary.id
  // Retain the old owner if ACP did not confirm the close. Retrying a load
  // must not attach a second worker to a possibly still-running session.
  await closeNativeSession(session)
  if (session.client.connection.signal.aborted) await closeCli(session.client.connection)
  if (state.opened.get(id) === session) state.opened.delete(id)
  await releaseAgyClient(state, session.client)
}

export function discardSession(state: AgState, session: OpenSession): Promise<void> | undefined {
  const id = session.summary.id
  if (state.opened.get(id) !== session) return
  const pending = state.closing.get(id)
  if (pending) return pending
  const closing = detachSession(state, session).finally(() => state.closing.delete(id))
  state.closing.set(id, closing)
  return closing
}

export async function attachSession(state: AgState, session: OpenSession, replay: boolean): Promise<void> {
  const { connection, info } = session.client
  const cwd = isBotWorkspacePath(state.opts.stateDir, session.summary.cwd)
    ? session.summary.cwd
    : await resolveDirectory(
        workspaceAccessRoots(state.opts.workspaceRoots, state.opts.workspaceMountedAccess),
        session.summary.cwd,
      )
  const mcpServers = toMcpServers(state.opts.resolveSessionMcp?.(session.summary.id))
  const method = !replay && info.agentCapabilities?.sessionCapabilities?.resume ? 'session/resume' : 'session/load'
  const result = await connection.agent.request(
    method,
    { sessionId: session.nativeId, cwd, mcpServers },
    deadline(120_000),
  )
  if (method === 'session/load') session.historyLoaded = true
  applySessionControls(state, session, result)
}

export async function loadSession(state: AgState, id: string, opts: LoadOptions = {}): Promise<OpenSession> {
  const { checkHistory = true, replay = true, unattended, model } = opts
  if (state.recovering) await state.recovering
  const owner = state.opened.get(id)
  if (
    state.journal.pending().includes(id) &&
    (!owner || owner.client.connection.signal.aborted || (!owner.history.live && !owner.starting))
  )
    await ensureAgyRecovery(state)
  const closing = state.closing.get(id)
  if (closing) await closing
  const loading = state.loading.get(id)
  if (loading) {
    const loaded = await loading
    if (!replay || loaded.historyLoaded || loaded.starting || loaded.history.live) return loaded
  }
  const existing = state.opened.get(id)
  if (
    checkHistory &&
    existing &&
    !existing.starting &&
    !existing.history.live &&
    (existing.history.turns.length || state.revisions.has(id))
  ) {
    const revision = historyRevisionOf(state, existing.nativeId)
    if (revision && revision !== existing.historyRevision) existing.stale = true
  }
  if (
    existing &&
    !existing.client.connection.signal.aborted &&
    (!existing.stale || existing.starting || existing.history.live) &&
    (!replay || existing.historyLoaded || existing.starting || existing.history.live)
  ) {
    existing.touched = Date.now()
    return existing
  }
  const pending = restoreSession(state, id, existing, { replay, unattended, model }).finally(() =>
    state.loading.delete(id),
  )
  state.loading.set(id, pending)
  return pending
}

async function restoreSession(
  state: AgState,
  id: string,
  existing?: OpenSession,
  opts: Omit<LoadOptions, 'checkHistory'> = {},
): Promise<OpenSession> {
  const summary = await getAgySession(state, id)
  if (!summary) throw new SessionNotFoundError(id)
  const models = supplierModels(state.opts.profile?.())
  const prefs = state.prefs.get(id)
  const saved = prefs?.model
  const requestedModel = opts.model && models.includes(opts.model) ? opts.model : undefined
  const model = requestedModel ?? (saved && models.includes(saved) ? saved : models[0])
  const unattended = opts.unattended ?? (prefs?.approvalPolicy ?? summary.approvalPolicy) === 'never'
  const replay = opts.replay !== false
  // Hand off ownership before starting a new client. Closing a native AGY
  // session can cancel its execution, so never overlap the two attachments.
  if (existing) await detachSession(state, existing)
  // A CLI process can keep a stale session snapshot even after close/load.
  // Use an isolated front when replacing an existing/stale attachment or
  // replaying history, while cold resume-only attaches reuse the shared
  // `--process-per-session` front to avoid paying a cold CLI spawn.
  const isolated = Boolean(existing || replay)
  const client = await getAgyClient(state, model, unattended, isolated)
  let session: OpenSession | undefined
  let attached = false
  try {
    session = openSession(state, summary, client, false)
    await attachSession(state, session, replay)
    attached = true
    if (session.historyLoaded) session.history.finish('completed')
    if (model) {
      await configureSessionModel(state, session, { model })
      state.prefs.set(id, { model })
    }
    // Opening history reports the remembered selection. The next turn applies it.
    if (summary.approvalPolicy && !summary.permissionModes?.includes(summary.approvalPolicy)) {
      summary.approvalPolicy = 'on-request'
      summary.sandbox = 'workspace-write'
      state.prefs.set(id, { approvalPolicy: 'on-request', sandbox: 'workspace-write' })
    }
    session.historyRevision = historyRevisionOf(state, session.nativeId)
    pruneSessions(state, session)
    return session
  } catch (err) {
    if (session) {
      if (attached) {
        // This front was allocated solely for the failed attachment. If close
        // itself fails, terminate it before allowing another restore attempt.
        try {
          await discardSession(state, session)
        } catch {
          if (isolated) await closeCli(client.connection)
          else if (state.opened.get(id) === session) state.opened.delete(id)
        }
      } else {
        if (state.opened.get(id) === session) state.opened.delete(id)
        await releaseAgyClient(state, client)
      }
    } else await releaseAgyClient(state, client)
    if (err instanceof RequestError && err.code === -32002) {
      state.known.delete(id)
      throw new SessionNotFoundError(id)
    }
    if (authRequired(err)) throw clientError(loginHint, 409)
    throw err
  }
}

function pruneSessions(state: AgState, current: OpenSession): void {
  const limit = Math.max(1, state.opts.maxOpenSessions ?? 6)
  const excess = state.opened.size - state.closing.size - limit
  if (excess <= 0) return
  const idle = [...state.opened.values()].filter(
    (s) =>
      s !== current &&
      !s.starting &&
      !s.history.live &&
      !state.loading.has(s.summary.id) &&
      !state.closing.has(s.summary.id),
  )
  for (const session of idle.sort((a, b) => a.touched - b.touched).slice(0, excess)) {
    void discardSession(state, session)?.catch(() => undefined)
  }
}

export async function getAgyTranscript(state: AgState, id: string, opts: PageOptions = {}): Promise<Transcript | null> {
  if (!(await getAgySession(state, id))) return null
  const session = await loadSession(state, id, { checkHistory: !opts.cursor, replay: true })
  return { session: session.summary, ...session.history.page(opts) }
}

export async function resumeAgySession(
  state: AgState,
  id: string,
  opts?: { model?: string; approvalPolicy?: ApprovalPolicy },
): Promise<SessionSummary | null> {
  if (!(await getAgySession(state, id))) return null
  const unattended = opts?.approvalPolicy === 'never' ? true : opts?.approvalPolicy !== undefined ? false : undefined
  const session = await loadSession(state, id, { checkHistory: false, replay: false, unattended, model: opts?.model })
  state.emit({ kind: 'commands.updated', threadId: id, commands: session.commands })
  return session.summary
}

export async function refreshAgySession(state: AgState, id: string): Promise<SessionSummary | null> {
  const summary = await getAgySession(state, id)
  if (!summary) return null
  const open = state.opened.get(id)
  if (
    open &&
    !open.starting &&
    !open.history.live &&
    !state.loading.has(id) &&
    !state.closing.has(id) &&
    !historyRevisionOf(state, open.nativeId) &&
    (open.history.turns.length || state.revisions.has(id))
  ) {
    // The trajectory revision is checked in loadSession. Installations without a
    // readable native revision fall back to the ACP list's timestamp.
    try {
      await discoverSessions(state, summary.cwd, (candidate) => candidate.id === id)
    } catch {
      // A transient metadata error must not prevent reading a cached chat.
    }
  }
  const session = await loadSession(state, id, { checkHistory: true, replay: true })
  state.emit({ kind: 'commands.updated', threadId: id, commands: session.commands })
  return session.summary
}

export async function deleteAgySession(state: AgState, id: string): Promise<void> {
  const summary = await getAgySession(state, id)
  if (!summary) throw new SessionNotFoundError(id)
  if (!summary.canDelete) throw clientError('此版本的 Antigravity CLI 仅支持在终端内删除会话。', 501)
  const open = state.opened.get(id)
  if (open?.history.live || open?.starting || state.loading.has(id) || state.closing.has(id))
    throw clientError('此 Antigravity 会话正在使用。', 409)
  const { connection } = open?.client ?? (await getAgyClient(state))
  await connection.agent.request('session/delete', { sessionId: id.slice(4) }, deadline())
  state.opened.delete(id)
  if (open) await releaseAgyClient(state, open.client)
  state.known.delete(id)
  state.revisions.delete(id)
  state.prefs.forget(id)
}
