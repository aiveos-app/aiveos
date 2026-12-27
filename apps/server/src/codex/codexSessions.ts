/**
 * Session listing, lookup, creation, resume, fork, resubscribe, and deletion
 * for `CodexProvider`.
 */
import type { SessionSummary } from '@aiveos/protocol'
import {
  SessionInUseError,
  SessionNotFoundError,
  SessionProviderMismatchError,
  type CreateSessionOptions,
  type ListSessionsOptions,
} from '../providers/types.js'
import {
  ATTENTION,
  isActiveWriterError,
  isProviderMismatchError,
  isUnknownThreadError,
  isUnmaterializedThreadError,
  mcpConfigFor,
  RESUBSCRIBE_CONCURRENCY,
  toMillis,
  type CodexContext,
} from './codexHelpers.js'
import { mapThreadStatus } from './mapEvents.js'
import { isApprovalPolicy, isUnattended, permissionPairFrom } from './permission.js'

export async function listCodexSessions(ctx: CodexContext, opts: ListSessionsOptions = {}): Promise<SessionSummary[]> {
  const res = (await ctx.client.request('thread/list', {
    cwd: opts.cwd ?? undefined,
    limit: opts.limit ?? 50,
    // A Codex profile changes the credentials and endpoint used for the
    // next turn, but it does not define a separate conversation store. The
    // app-server defaults an omitted modelProviders filter to the currently
    // configured provider, which makes sessions disappear after switching
    // profiles (and also hides sessions created before the profile was
    // enabled). An explicitly empty list means "all providers".
    modelProviders: [],
    // NOTE: ThreadSortKey is snake_case on the wire — 'recency_at', not
    // 'recencyAt'. The server rejects the camelCase form with -32600.
    sortKey: 'recency_at',
    sortDirection: 'desc',
    // true = the archive, and ONLY the archive; false = everything else. The
    // two are disjoint sets, not a widening, which is why the flag below can
    // be filled in from the request.
    archived: opts.archived ?? false,
    // The app-server's own title filter. Its documented scope is the
    // EXTRACTED THREAD TITLE and it does not look at the transcript, so a hit
    // is not a promise that the word appears in the conversation — see
    // `ListSessionsOptions.search`. Empty string would be a filter matching
    // nothing on some servers, so it is sent as absent.
    searchTerm: opts.search || undefined,
  })) as any

  const data = res?.data ?? []
  return data.map((t: any): SessionSummary => {
    const status = ctx.status.get(t.id) ?? mapThreadStatus(t.status)
    return {
      id: t.id,
      provider: ctx.id,
      title: t.name ?? t.preview?.slice(0, 60) ?? 'Untitled',
      preview: t.preview ?? '',
      cwd: t.cwd ?? '',
      projectId: t.cwd ?? null,
      status,
      model: t.model ?? null,
      reasoningEffort: t.reasoningEffort ?? null,
      createdAt: toMillis(t.createdAt),
      updatedAt: toMillis(t.recencyAt ?? t.updatedAt),
      needsAttention: ATTENTION.includes(status),
      ...ctx.lastPair(t.id),
      ...ctx.filedAs(t.id),
      // Every row of an archive listing is archived by construction — the
      // app-server filtered on exactly that. See `filedAs` for why the flag
      // cannot come from the thread itself.
      ...(opts.archived ? { archived: true } : {}),
    }
  })
}

export async function getCodexSession(ctx: CodexContext, threadId: string): Promise<SessionSummary | null> {
  let res: any
  try {
    res = await ctx.client.request('thread/read', { threadId, includeTurns: false })
  } catch (err) {
    // `thread not loaded` here means the app-server has neither a rollout for
    // this id nor the thread in memory. A provider/model mismatch can leave
    // a perfectly valid saved thread unloaded, though, so ask the durable
    // list before declaring it gone. The list is explicitly unfiltered by
    // model provider for the same reason as `listSessions`.
    if (isUnknownThreadError(err)) return sessionFromListing(ctx, threadId)
    throw err
  }
  const t = res?.thread
  if (!t) return null
  const status = ctx.status.get(t.id) ?? mapThreadStatus(t.status)
  ctx.status.set(t.id, status)
  // A disk read succeeds for unloaded threads too; it does not attach them.
  if (t.status?.type === 'notLoaded') ctx.attached.delete(t.id)
  else ctx.attached.add(t.id)
  return {
    id: t.id,
    provider: ctx.id,
    title: t.name ?? t.preview?.slice(0, 60) ?? 'Untitled',
    preview: t.preview ?? '',
    cwd: t.cwd ?? '',
    projectId: t.cwd ?? null,
    status,
    model: t.model ?? null,
    reasoningEffort: t.reasoningEffort ?? null,
    createdAt: toMillis(t.createdAt),
    updatedAt: toMillis(t.recencyAt ?? t.updatedAt),
    needsAttention: ATTENTION.includes(status),
    ...ctx.lastPair(t.id),
    ...ctx.filedAs(t.id),
  }
}

/**
 * Read metadata for a saved thread without loading it into the active
 * provider. This also supports servers that reject `thread/read` for an
 * unloaded thread. `thread/turns/list` can still read its persisted rollout.
 */
async function sessionFromListing(ctx: CodexContext, threadId: string): Promise<SessionSummary | null> {
  if (threadId.startsWith('agy:') || threadId.startsWith('ses_')) return null
  for (const archived of [false, true]) {
    try {
      const res: any = await ctx.client.request('thread/list', {
        limit: 200,
        modelProviders: [],
        sortKey: 'recency_at',
        sortDirection: 'desc',
        archived,
      })
      const t = (res?.data ?? []).find((item: any) => item?.id === threadId)
      if (!t) continue
      const status = ctx.status.get(t.id) ?? mapThreadStatus(t.status)
      ctx.status.set(t.id, status)
      return {
        id: t.id,
        provider: ctx.id,
        title: t.name ?? t.preview?.slice(0, 60) ?? 'Untitled',
        preview: t.preview ?? '',
        cwd: t.cwd ?? '',
        projectId: t.cwd ?? null,
        status,
        model: t.model ?? null,
        reasoningEffort: t.reasoningEffort ?? null,
        createdAt: toMillis(t.createdAt),
        updatedAt: toMillis(t.recencyAt ?? t.updatedAt),
        needsAttention: ATTENTION.includes(status),
        ...ctx.lastPair(t.id),
        ...ctx.filedAs(t.id),
        ...(archived ? { archived: true } : {}),
      }
    } catch {
      // The resume error is more useful to the caller if the app-server is
      // unavailable. A later retry can perform the same durable lookup.
    }
  }
  return null
}

export async function createCodexSession(ctx: CodexContext, opts: CreateSessionOptions): Promise<SessionSummary> {
  const mcp = opts.mcpServer
  const sandbox = mcp ? 'read-only' : (opts.sandbox ?? 'workspace-write')
  // Narrowed, not merely defaulted: since the protocol's `ApprovalPolicy` also
  // carries Claude's `'auto'`, this is the point where a value the app-server
  // has no meaning for would otherwise be forwarded verbatim — and the
  // `permissionPairFrom` below would record nothing, leaving the payload and
  // the store disagreeing about what the thread is on.
  const approvalPolicy = isApprovalPolicy(opts.approvalPolicy) ? opts.approvalPolicy : 'on-request'
  const mcpConfig = mcpConfigFor(mcp)
  const res = (await ctx.client.request('thread/start', {
    cwd: opts.cwd,
    model: opts.model ?? undefined,
    // NOTE: thread/start takes `sandbox` (enum string), NOT `sandboxPolicy`
    // (object) — the object form is only valid on turn/start.
    sandbox,
    approvalPolicy,
    ...(mcpConfig ? { config: mcpConfig } : {}),
  })) as any

  const t = res.thread
  ctx.status.set(t.id, 'idle')
  ctx.attached.add(t.id)
  // Remember what `thread/start` was actually given — the defaults above are
  // ours, and after this call they are the thread's. Writing at creation
  // rather than at the first turn is the point: the phone may not send a
  // message for hours, and the composer seeds from this, so without it the
  // first message would go out as 按需确认 and downgrade the session the user
  // had just set up.
  const started = permissionPairFrom(sandbox, approvalPolicy)
  if (started) ctx.prefs.set(t.id, started)
  return {
    id: t.id,
    provider: ctx.id,
    title: t.name ?? t.preview?.slice(0, 60) ?? 'New session',
    preview: t.preview ?? '',
    cwd: res.cwd ?? t.cwd ?? opts.cwd,
    projectId: res.cwd ?? opts.cwd,
    status: 'idle',
    model: res.model ?? null,
    reasoningEffort: t.reasoningEffort ?? null,
    createdAt: toMillis(t.createdAt ?? Date.now() / 1000),
    updatedAt: toMillis(t.updatedAt ?? Date.now() / 1000),
    needsAttention: false,
    ...ctx.lastPair(t.id),
    ...ctx.filedAs(t.id),
  }
}

/**
 * Load a session for interaction. `thread/resume` is what re-establishes the
 * subscription after an app-server restart, so this is called both when the
 * user opens a session and after every reconnect.
 */
export async function resumeCodexSession(
  ctx: CodexContext,
  threadId: string,
  opts: { model?: string; requireLoaded?: boolean } = {},
): Promise<SessionSummary | null> {
  let res: any
  try {
    const modelProvider = ctx.currentModelProvider()
    const mcpConfig = mcpConfigFor(ctx.resolveSessionMcp?.(threadId))
    res = await ctx.client.request('thread/resume', {
      threadId,
      ...(modelProvider ? { modelProvider } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(mcpConfig ? { config: mcpConfig } : {}),
      excludeTurns: true,
    })
  } catch (err) {
    // A thread with no messages yet has no rollout to resume. It is still
    // live in the app-server (we just created it), so this is not a failure.
    // The read/list fallback below recovers both that metadata and saved
    // threads that could not be loaded with the selected provider. For an id
    // the app-server has never heard of, both lookups return null and the
    // route answers with a 404.
    if (isActiveWriterError(err)) throw new SessionInUseError(threadId)
    if (isProviderMismatchError(err)) {
      ctx.attached.delete(threadId)
      throw new SessionProviderMismatchError(threadId)
    }
    // Other validation failures can be model-specific: let the user open
    // readable history and select a compatible model. Key mismatches above
    // require a copy and must not be mistaken for successful attachment.
    // This also recovers fresh threads with no rollout yet.
    let readable: SessionSummary | null = null
    try {
      readable = await getCodexSession(ctx, threadId)
    } catch {
      // Preserve the original resume error below. A read failure can be a
      // transient app-server problem rather than evidence that the thread
      // is gone.
    }
    if (readable) {
      if (opts.requireLoaded && !ctx.attached.has(threadId)) throw err
      return readable
    }
    if (isUnmaterializedThreadError(err)) return null
    // Anything else the app-server calls an unknown thread. Unreachable with
    // today's wording — `thread/resume` says `no rollout found`, which the
    // branch above takes — but this is the same class of answer as the RPCs
    // that go through `threadRpc`, and a reworded message would otherwise
    // surface as a 500 on opening a session.
    if (isUnknownThreadError(err)) throw new SessionNotFoundError(threadId)
    throw err
  }
  const t = res?.thread
  const status = ctx.status.get(threadId) ?? mapThreadStatus(t?.status)
  if (!t) return null
  ctx.status.set(threadId, status)
  ctx.attached.add(threadId)
  const retry = ctx.retryNotices.get(threadId)
  if (retry) ctx.emitEvent(retry)
  // One line per thread per process when the level we are about to put back on
  // screen is an unattended one. The screen says it too — the picker renders
  // 完全访问 in the warning colour for as long as the session is on it — this
  // is for whoever reads the service log. Gated because this method runs on
  // every open, every reconnect and once per extra subscriber; see `noticed`.
  const remembered = ctx.remembered(t.id)
  if (remembered && isUnattended(remembered) && !ctx.noticed.has(t.id)) {
    ctx.noticed.add(t.id)
    ctx.notice(`session ${t.id} opens on ${remembered.sandbox}/${remembered.approvalPolicy}: unattended tool calls`)
  }
  return {
    id: t.id,
    provider: ctx.id,
    title: t.name ?? t.preview?.slice(0, 60) ?? 'Untitled',
    preview: t.preview ?? '',
    cwd: res.cwd ?? t.cwd ?? '',
    projectId: res.cwd ?? t.cwd ?? null,
    status,
    model: res.model ?? t.model ?? null,
    reasoningEffort: t.reasoningEffort ?? null,
    createdAt: toMillis(t.createdAt),
    updatedAt: toMillis(t.recencyAt ?? t.updatedAt),
    needsAttention: ATTENTION.includes(status),
    ...ctx.lastPair(t.id),
    ...ctx.filedAs(t.id),
  }
}

export async function forkCodexSession(
  ctx: CodexContext,
  threadId: string,
  branch?: { turnId: string; title: string },
): Promise<SessionSummary> {
  const modelProvider = ctx.currentModelProvider()
  const model = ctx.connection?.()?.model
  const res = await ctx.threadRpc<any>(threadId, 'thread/fork', {
    ...(modelProvider ? { modelProvider } : {}),
    ...(model ? { model } : {}),
    ...(branch ? { lastTurnId: branch.turnId } : {}),
    excludeTurns: true,
    // A source thread may have an active goal. Copy it without immediately
    // starting work before the user sends the next message in the new thread.
    deferGoalContinuation: true,
  })

  const t = res.thread
  if (branch) {
    try {
      await ctx.threadRpc(t.id, 'thread/name/set', { name: branch.title })
    } catch (err) {
      await deleteCodexSession(ctx, t.id).catch(() => undefined)
      throw err
    }
  }
  const status = mapThreadStatus(t.status)
  ctx.status.set(t.id, status)
  ctx.attached.add(t.id)
  // Before the summary below, so the fork reports what it inherited instead of
  // nothing. The app-server copies the transcript; it copies no settings.
  ctx.prefs.copy(threadId, t.id)
  return {
    id: t.id,
    provider: ctx.id,
    title: branch?.title ?? t.name ?? t.preview?.slice(0, 60) ?? 'Untitled',
    preview: t.preview ?? '',
    cwd: res.cwd ?? t.cwd ?? '',
    projectId: res.cwd ?? t.cwd ?? null,
    status,
    model: res.model ?? t.model ?? null,
    reasoningEffort: t.reasoningEffort ?? null,
    createdAt: toMillis(t.createdAt),
    updatedAt: toMillis(t.recencyAt ?? t.updatedAt),
    needsAttention: ATTENTION.includes(status),
    ...ctx.lastPair(t.id),
    ...ctx.filedAs(t.id),
  }
}

/** Re-subscribe every thread we know about. Called after a reconnect. */
export async function resubscribeAllCodexSessions(ctx: CodexContext): Promise<void> {
  const ids = [...ctx.status.keys()]
  if (ids.length === 0) return
  const concurrency = Math.min(RESUBSCRIBE_CONCURRENCY, ids.length)
  let cursor = 0
  const worker = async () => {
    while (cursor < ids.length) {
      const threadId = ids[cursor++]
      if (!threadId) continue
      try {
        await resumeCodexSession(ctx, threadId)
      } catch {
        // Thread may have been deleted while we were away; drop it.
        ctx.status.delete(threadId)
        ctx.attached.delete(threadId)
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
}

export async function deleteCodexSession(ctx: CodexContext, threadId: string): Promise<void> {
  await ctx.threadRpc(threadId, 'thread/delete')
  ctx.status.delete(threadId)
  ctx.attached.delete(threadId)
  ctx.retryNotices.delete(threadId)
  // After the RPC, unlike Claude which forgets first: a delete that failed
  // leaves a live thread behind, and its remembered level should outlive the
  // attempt rather than be dropped by a call that never happened.
  ctx.prefs.forget(threadId)
  ctx.noticed.delete(threadId)
}
