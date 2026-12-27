import type { FastifyInstance, FastifyReply } from 'fastify'
import type { ApprovalPolicy, SandboxMode, SessionSummary } from '@aiveos/protocol'
import type { FirstTurnLessons } from '../memory/lessons.js'
import type { Config } from '../config.js'
import type { SessionColors } from '../providers/sessionColors.js'
import type { SessionFavorites } from '../providers/sessionFavorites.js'
import type { SessionUnread } from '../providers/sessionUnread.js'
import type { ConversationService } from '../conversations/service.js'
import { registry } from '../providers/registry.js'
import { DEFAULT_PAGE_ITEMS } from '../providers/page.js'
import { probeCache } from '../providers/probeCache.js'
import { readProviderModels } from '../providers/modelCache.js'
import { SessionInUseError, SessionNotFoundError, SessionProviderMismatchError } from '../providers/types.js'
import { requireAuth } from './guards.js'
import { resolveDirectory, workspaceAccessRoots, WorkspaceError } from '../files/workspace.js'
import type { AgentProfileStore } from '../agents/profiles.js'
import { isAgentRuntimeId } from '../agents/manifest.js'
import { OPENCODE_PROFILE_PROVIDER, opencodeProfileModelId } from '../agents/profileRuntime.js'
import { isBotWorkspacePath } from '../bots/workspace.js'
import { ProjectNameStore, projectNameKey } from '../providers/projectNames.js'

/**
 * The sentinel `?provider=` value meaning "every provider, merged".
 *
 * Deliberately not in @aiveos/protocol: that package is types-only (the
 * server imports nothing from it at runtime, which is what keeps `rootDir: src`
 * building), and a shared runtime constant would break that.
 */
const ALL_PROVIDERS = 'all'
const PROVIDER_LIST_TIMEOUT_MS = 8_000

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
      timer.unref?.()
    }),
  ]).finally(() => clearTimeout(timer))
}

type ProviderModelsRequest = { Params: { provider: string }; Querystring: { model?: string; refresh?: string } }

/**
 * How much of a `?search=` is looked at.
 *
 * A session title is extracted from a prompt, so it is short; anything past
 * this is not a search, it is a paste. Truncating rather than rejecting keeps a
 * long paste from becoming an error the user cannot see the cause of, and the
 * only thing it can cost is missing a session whose entire title happens to sit
 * beyond the cut. Length only — the value itself is passed through untouched to
 * a provider, which decides what matching means.
 */
const MAX_SEARCH_LENGTH = 200
const titleSegments = new Intl.Segmenter('zh', { granularity: 'grapheme' })

function branchTitle(title: string): string {
  const prefix = Array.from(titleSegments.segment(title.trim() || '会话'), ({ segment }) => segment)
    .slice(0, 40)
    .join('')
    .trimEnd()
  return `${prefix} 分支`
}

/**
 * Answer 404 when the provider turns out not to have the session, and rethrow
 * anything else.
 *
 * Only the routes whose provider reports an unknown id by throwing need this:
 * `GET /api/sessions/:id` and `POST /open` get `null` instead and already have
 * a 404 branch of their own. Without it a request for a session that no longer
 * exists — a Codex thread whose app-server has since restarted, most often —
 * came back as a 500 carrying the app-server's own wording ("no rollout found
 * for thread id …"), which reads as a server fault rather than "it is gone".
 */
function notFoundOr(err: unknown, reply: FastifyReply) {
  if (err instanceof SessionNotFoundError) {
    return reply.code(404).send({ error: 'session not found' })
  }
  throw err
}

export function registerSessionRoutes(
  app: FastifyInstance,
  config: Config,
  profiles?: AgentProfileStore,
  lessonRecall?: FirstTurnLessons,
  conversations?: ConversationService,
  sessionColors?: SessionColors,
  sessionFavorites?: SessionFavorites,
  isBotSession?: (sessionId: string) => boolean,
  sessionUnread?: SessionUnread,
): void {
  const auth = { preHandler: requireAuth(config) }
  const hideBotSessions = (items: SessionSummary[], includeBots: boolean) =>
    includeBots
      ? items
      : items.filter((item) => !isBotSession?.(item.id) && !isBotWorkspacePath(config.stateDir, item.cwd))

  // ------------------------------------------------------------ providers

  app.get<{ Querystring: { refresh?: string } }>('/api/providers', auth, async (req, reply) => {
    // Through the cache, because probing is not a status read: Claude's spawns
    // a ~230 MB native CLI binary, and Codex's can wait out the app-server's
    // 30 s readiness timeout. Un-cached, both were paid again on every visit to
    // the session list and the settings screen.
    reply.header('cache-control', 'no-store')
    const statuses = await Promise.all(
      registry
        .list()
        .map((provider) =>
          probeCache.probe(provider, { force: req.query.refresh === 'antigravity' && provider.id === 'antigravity' }),
        ),
    )
    return {
      data: statuses.map((status) =>
        conversations?.supports(status.id)
          ? { ...status, conversationSwitch: true, conversationReceipts: true }
          : status,
      ),
      default: registry.default?.id ?? null,
    }
  })

  app.get<{ Params: { provider: string }; Querystring: { refresh?: string } }>(
    '/api/providers/:provider/quota',
    auth,
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      const provider = registry.require(req.params.provider)
      return { data: (await provider.accountQuota?.(req.query.refresh === '1')) ?? null }
    },
  )

  app.get<ProviderModelsRequest>('/api/providers/:provider/models', auth, async (req, reply) => {
    const provider = registry.require(req.params.provider)
    const model = req.query.model
    if (model !== undefined && (typeof model !== 'string' || model.length > 256))
      return reply.code(400).send({ error: 'Invalid model' })
    reply.header('cache-control', 'no-store')
    const { data: detected, ...cache } = await readProviderModels(provider, model, req.query.refresh === '1')
    const profile = isAgentRuntimeId(provider.id) ? profiles?.current(provider.id) : undefined
    const saved = profile?.models ?? []
    const configured = profile?.model ?? ''
    const savedContextWindows = profile?.modelContextWindows ?? {}
    const canonical = (id: string) =>
      provider.id === 'opencode' ? `${OPENCODE_PROFILE_PROVIDER}/${opencodeProfileModelId(id) ?? id}` : id
    const profileKey = (id: string) =>
      provider.id === 'opencode' && id.startsWith(`${OPENCODE_PROFILE_PROVIDER}/`)
        ? (opencodeProfileModelId(id) ?? id)
        : id
    const savedIds = saved.map(canonical)
    const configuredId = configured ? canonical(configured) : ''
    // OpenCode's native catalogue can include other providers. Keep the
    // route defensive as well as the provider: an explicit profile list is
    // the complete model picker for that profile.
    const allowed = provider.id === 'opencode' && savedIds.length ? new Set([...savedIds, configuredId]) : null
    const visible = allowed ? detected.filter((model) => allowed.has(model.id)) : detected
    const known = new Set(visible.map((model) => model.id))
    const manual = savedIds
      .filter((id) => !known.has(id))
      .map((id) => ({
        id,
        displayName: id,
        ...(savedContextWindows[profileKey(id)] ? { contextWindow: savedContextWindows[profileKey(id)] } : {}),
      }))
    if (configuredId && !known.has(configuredId) && !savedIds.includes(configuredId))
      manual.unshift({
        id: configuredId,
        displayName: configuredId,
        ...(savedContextWindows[profileKey(configuredId)]
          ? { contextWindow: savedContextWindows[profileKey(configuredId)] }
          : {}),
      })
    const enriched = visible.map((model) =>
      model.contextWindow || !savedContextWindows[profileKey(model.id)]
        ? model
        : { ...model, contextWindow: savedContextWindows[profileKey(model.id)] },
    )
    return { data: [...manual, ...enriched], ...cache }
  })

  // ------------------------------------------------------------- projects

  const projectNames = new ProjectNameStore(config.stateDir)

  app.get('/api/projects', auth, async (req) => {
    const provider = registry.default
    const projects = (provider ? await provider.listProjects() : []).filter(
      (project) => !isBotWorkspacePath(config.stateDir, project.path),
    )
    const names = (() => {
      try {
        return projectNames.list()
      } catch (err) {
        req.log.warn({ err }, 'could not read project names')
        return []
      }
    })()
    const byPath = new Map(names.map((item) => [projectNameKey(item.path), item.name]))
    req.log.debug({ count: projects.length }, 'listed projects')
    return {
      data: projects.map((project) => ({ ...project, name: byPath.get(projectNameKey(project.path)) ?? project.name })),
      names,
      defaultCwd: config.workspaceDefaultCwd ?? config.workspaceRoots[0],
      mountedAccess: Boolean(config.workspaceMountedAccess),
    }
  })

  app.patch<{ Body: { path?: unknown; name?: unknown } }>('/api/projects', auth, async (req, reply) => {
    const { path, name } = req.body ?? {}
    const renamed = projectNames.rename(path, name)
    if (!renamed) return reply.code(400).send({ error: '项目路径或名称无效' })
    return renamed
  })

  // ------------------------------------------------------------- sessions

  app.get<{
    Querystring: {
      provider?: string
      cwd?: string
      limit?: string
      archived?: string
      search?: string
      includeBots?: string
    }
  }>('/api/sessions', auth, async (req) => {
    const limit = req.query.limit ? Number(req.query.limit) : 50
    const archived = req.query.archived === 'true'
    const includeBots = req.query.includeBots === 'true'
    // Passed through to the provider as-is (bar the length cut): what a search
    // matches is the backend's business, and the two differ — Codex forwards it
    // to the app-server as a title filter, Claude matches in memory. Neither
    // searches transcripts, which is why the client must not promise that.
    const search = req.query.search?.slice(0, MAX_SEARCH_LENGTH)

    // `provider=all` is the list screen's "my coding agents" view: every
    // provider, merged and sorted as one list, because a page called "my
    // sessions" that hides half of them is a bug. Merging here rather than in
    // the browser is also what lets that screen fire its request immediately:
    // fanning out client-side required naming the providers first, and naming
    // them meant waiting for /api/providers to finish probing.
    if (req.query.provider === ALL_PROVIDERS) {
      const lists = await Promise.all(
        registry.list().map((provider) =>
          withTimeout(
            provider.listSessions({ cwd: req.query.cwd, limit, archived, search }),
            PROVIDER_LIST_TIMEOUT_MS,
            `listSessions(${provider.id})`,
          )
            .then((data) => {
              // Where the routing index learns these sessions, exactly as the
              // single-provider path below does.
              for (const session of data) registry.bind(provider.id, session.id)
              return data
            })
            // One provider being down or hung must not blank or stall the whole list.
            .catch((err): SessionSummary[] => {
              req.log.warn({ err, provider: provider.id }, 'listing sessions failed')
              return []
            }),
        ),
      )
      const native = lists.flat().sort((a, b) => b.updatedAt - a.updatedAt)
      const merged =
        conversations?.mergeList(native, { provider: ALL_PROVIDERS, cwd: req.query.cwd, limit, search, archived }) ??
        native
      return {
        data: hideBotSessions(merged, includeBots),
      }
    }

    // A named provider, or the default one — **not** every provider merged.
    // Measured: without `provider` this returns 38 Codex sessions and silently
    // omits the 33 Claude ones, which is the pre-Claude contract kept intact
    // (Codex is registered first, so `default` is still Codex). Callers that
    // want them all ask for `provider=all` explicitly.
    const provider = registry.get(req.query.provider ?? '') ?? registry.default
    if (!provider) return { data: [] }
    const data = await provider
      .listSessions({
        cwd: req.query.cwd,
        limit,
        archived,
        search,
      })
      .catch((error) => {
        if (!conversations?.supports(provider.id)) throw error
        req.log.warn({ err: error, provider: provider.id }, 'listing native sessions failed')
        return []
      })
    // This is where the routing index gets populated for the common case: a
    // client lists sessions and then opens one by id, without ever naming the
    // provider again.
    for (const session of data) registry.bind(provider.id, session.id)
    const merged =
      conversations?.mergeList(data, { ...req.query, provider: provider.id, limit, search, archived }) ?? data
    return {
      data: hideBotSessions(merged, includeBots),
    }
  })

  app.post<{
    Body: {
      provider?: string
      cwd: string
      model?: string
      sandbox?: SandboxMode
      approvalPolicy?: ApprovalPolicy
    }
  }>('/api/sessions', auth, async (req, reply) => {
    const provider = registry.get(req.body?.provider ?? '') ?? registry.default
    if (!provider) return reply.code(503).send({ error: 'no provider available' })
    if (!req.body?.cwd) return reply.code(400).send({ error: 'cwd is required' })

    let cwd: string
    try {
      cwd = await resolveDirectory(
        workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess),
        req.body.cwd,
      )
    } catch (err) {
      if (err instanceof WorkspaceError) {
        return reply.code(err.status).send({ error: err.message })
      }
      throw err
    }

    const session = await provider.createSession({
      cwd,
      model: req.body.model,
      sandbox: req.body.sandbox,
      approvalPolicy: req.body.approvalPolicy,
    })
    registry.bind(provider.id, session.id)
    lessonRecall?.register(provider, session, cwd)
    return reply.code(201).send(conversations?.register(provider, session) ?? session)
  })

  app.get<{
    Params: { id: string }
    Querystring: { limit?: string; cursor?: string; items?: string }
  }>('/api/sessions/:id', auth, async (req, reply) => {
    // Clamped rather than passed through: Claude's page size decides how much
    // of a possibly 200 MB JSONL the tail reader has to scan, and `limit` is
    // a query parameter a phone (or anything else) can set freely.
    const requested = Number(req.query.limit)
    // Floored as well as capped: a fractional limit would reach the app-server
    // RPC and the tail reader's prompt arithmetic as-is.
    const limit = Number.isFinite(requested) && requested > 0 ? Math.max(1, Math.min(Math.floor(requested), 200)) : 60
    // Old web clients omit items when reconnecting. Keep those snapshots
    // bounded too, without changing the explicit turn-limit API.
    const requestedItems = Number(req.query.items)
    const targetItems =
      Number.isFinite(requestedItems) && requestedItems >= 1
        ? Math.min(Math.floor(requestedItems), 500)
        : req.query.limit === undefined
          ? DEFAULT_PAGE_ITEMS
          : undefined
    const page = {
      // 60 when the caller does not choose: a session that ran all day is
      // exactly the one worth reopening, and everything older is reachable
      // via `nextCursor` / `hasMore`. The web client asks for an item budget
      // instead, because one turn can be one card or several hundred.
      limit,
      ...(targetItems ? { targetItems } : {}),
      ...(req.query.cursor ? { cursor: req.query.cursor } : {}),
    }
    if (conversations?.get(req.params.id)) {
      const transcript = await conversations.transcript(req.params.id, page)
      return transcript ?? reply.code(404).send({ error: 'session not found' })
    }
    if (conversations?.isChild(req.params.id)) return reply.code(404).send({ error: 'session not found' })
    const provider = await registry.forSession(req.params.id)
    if (!provider) return reply.code(503).send({ error: 'no provider available' })
    const transcript = await provider.getTranscript(req.params.id, page)
    if (!transcript) return reply.code(404).send({ error: 'session not found' })
    return provider.forkSessionFromTurn ? { ...transcript, canForkFromTurn: true } : transcript
  })

  app.patch<{
    Params: { id: string }
    Body: { name?: string; archived?: boolean; pinned?: boolean }
  }>('/api/sessions/:id', auth, async (req, reply) => {
    const conversation = conversations?.get(req.params.id)
    if (conversation && conversations) {
      if (conversation.deleted) return reply.code(404).send({ error: 'session not found' })
      conversations.updateMetadata(req.params.id, {
        ...(typeof req.body?.name === 'string' ? { title: req.body.name } : {}),
        ...(typeof req.body?.archived === 'boolean' ? { archived: req.body.archived } : {}),
        ...(typeof req.body?.pinned === 'boolean' ? { pinned: req.body.pinned } : {}),
      })
      if (typeof req.body?.name === 'string') updateFavoriteTitle(req.params.id, req.body.name)
      return { ok: true }
    }
    if (conversations?.isChild(req.params.id)) return reply.code(404).send({ error: 'session not found' })
    const provider = await registry.forSession(req.params.id)
    if (!provider) return reply.code(503).send({ error: 'no provider available' })
    // A pin that silently does nothing is worse than a button that is not
    // offered, so a provider without one is answered honestly instead of with
    // the `{ ok: true }` below. Both of today's implement it; this is for the
    // provider that does not exist yet. The `archiveSession` guard above keeps
    // its old shape on purpose — it predates this and is only a future-proofing
    // no-op, not a claim the pin makes.
    if (typeof req.body?.pinned === 'boolean' && !provider.pinSession) {
      return reply.code(501).send({ error: 'session_pin_not_supported' })
    }
    try {
      if (typeof req.body?.name === 'string') {
        await provider.renameSession(req.params.id, req.body.name)
        updateFavoriteTitle(req.params.id, req.body.name)
      }
      if (typeof req.body?.archived === 'boolean' && provider.archiveSession) {
        await provider.archiveSession(req.params.id, req.body.archived)
      }
      if (typeof req.body?.pinned === 'boolean') {
        await provider.pinSession?.(req.params.id, req.body.pinned)
      }
    } catch (err) {
      return notFoundOr(err, reply)
    }
    return { ok: true }
  })

  function updateFavoriteTitle(id: string, title: string) {
    try {
      sessionFavorites?.updateTitle(id, title)
    } catch (err) {
      app.log.warn({ err }, 'Could not update favorited session title')
    }
  }

  function forgetColor(id: string) {
    try {
      sessionColors?.set(id, null)
    } catch (err) {
      app.log.warn({ err }, 'Could not remove deleted session color')
    }
    try {
      sessionFavorites?.set(id, null)
    } catch (err) {
      app.log.warn({ err }, 'Could not remove deleted session favorite')
    }
    try {
      sessionUnread?.set(id, false)
    } catch (err) {
      app.log.warn({ err }, 'Could not remove deleted session unread state')
    }
  }
  app.delete<{ Params: { id: string } }>('/api/sessions/:id', auth, async (req, reply) => {
    if (conversations?.get(req.params.id)) {
      conversations.remove(req.params.id)
      forgetColor(req.params.id)
      return { ok: true }
    }
    if (conversations?.isChild(req.params.id)) return reply.code(404).send({ error: 'session not found' })
    const provider = await registry.forSession(req.params.id)
    if (!provider) return reply.code(503).send({ error: 'no provider available' })
    try {
      await provider.deleteSession(req.params.id)
    } catch (err) {
      return notFoundOr(err, reply)
    }
    registry.forget(req.params.id)
    forgetColor(req.params.id)
    lessonRecall?.forget(provider, req.params.id)
    return { ok: true }
  })

  // Explicitly (re)open a session so the backend streams for it again.
  app.post<{ Params: { id: string } }>('/api/sessions/:id/open', auth, async (req, reply) => {
    if (conversations?.get(req.params.id)) {
      const session = await conversations.attach(req.params.id)
      return session ?? reply.code(404).send({ error: 'session not found' })
    }
    if (conversations?.isChild(req.params.id)) return reply.code(404).send({ error: 'session not found' })
    const provider = await registry.forSession(req.params.id)
    if (!provider) return reply.code(503).send({ error: 'no provider available' })
    try {
      const session = await (provider.refreshSession?.(req.params.id) ?? provider.resumeSession(req.params.id))
      if (!session) return reply.code(404).send({ error: 'session not found' })
      if (session.cwd) lessonRecall?.register(provider, session, session.cwd, true)
      return session
    } catch (err) {
      if (err instanceof SessionInUseError || err instanceof SessionProviderMismatchError) {
        return reply.code(409).send({ error: err.code, message: err.message })
      }
      return notFoundOr(err, reply)
    }
  })

  app.post<{ Params: { id: string } }>('/api/sessions/:id/fork', auth, async (req, reply) => {
    if (conversations?.get(req.params.id)) return reply.code(201).send(conversations.fork(req.params.id))
    if (conversations?.isChild(req.params.id)) return reply.code(404).send({ error: 'session not found' })
    const provider = await registry.forSession(req.params.id)
    if (!provider) return reply.code(503).send({ error: 'no provider available' })
    if (!provider.forkSession) {
      return reply.code(501).send({ error: 'session_fork_not_supported' })
    }
    let session: SessionSummary
    try {
      session = await provider.forkSession(req.params.id)
    } catch (err) {
      return notFoundOr(err, reply)
    }
    registry.bind(provider.id, session.id)
    return reply.code(201).send(session)
  })

  app.post<{ Params: { id: string }; Body: { turnId?: string } }>(
    '/api/sessions/:id/fork-turn',
    auth,
    async (req, reply) => {
      const turnId = req.body?.turnId
      if (typeof turnId !== 'string' || !/^[a-zA-Z0-9:_-]{1,128}$/.test(turnId)) {
        return reply.code(400).send({ error: 'invalid_turn_id' })
      }
      const { id } = req.params
      if (conversations?.get(id)) return reply.code(201).send(conversations.fork(id, turnId))
      if (conversations?.isChild(id)) return reply.code(404).send({ error: 'session not found' })
      const provider = await registry.forSession(id)
      if (!provider) return reply.code(503).send({ error: 'no provider available' })
      if (!provider.forkSessionFromTurn) return reply.code(501).send({ error: 'session_fork_not_supported' })
      try {
        const source = await provider.getSession(id)
        if (!source) return reply.code(404).send({ error: 'session not found' })
        const session = await provider.forkSessionFromTurn(id, turnId, branchTitle(source.title))
        registry.bind(provider.id, session.id)
        return reply.code(201).send(session)
      } catch (err) {
        return notFoundOr(err, reply)
      }
    },
  )
}
