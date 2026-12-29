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
import { SessionInUseError, SessionNotFoundError, SessionProviderMismatchError } from '../providers/types.js'
import { requireAuth } from './guards.js'
import { resolveDirectory, workspaceAccessRoots, WorkspaceError } from '../files/workspace.js'
import type { AgentProfileStore } from '../agents/profiles.js'
import { isAnyBotWorkspacePath } from '../bots/workspace.js'
import { registerProviderAndProjectRoutes } from './sessionProviders.js'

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

/**
 * How much of a `?search=` is looked at.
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
      : items.filter((item) => !isBotSession?.(item.id) && !isAnyBotWorkspacePath(config.stateDir, item.cwd))

  registerProviderAndProjectRoutes(app, config, auth, profiles, conversations)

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
    const search = req.query.search?.slice(0, MAX_SEARCH_LENGTH)

    if (req.query.provider === ALL_PROVIDERS) {
      const lists = await Promise.all(
        registry.list().map((provider) =>
          withTimeout(
            provider.listSessions({ cwd: req.query.cwd, limit, archived, search }),
            PROVIDER_LIST_TIMEOUT_MS,
            `listSessions(${provider.id})`,
          )
            .then((data) => {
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
    const requested = Number(req.query.limit)
    const limit = Number.isFinite(requested) && requested > 0 ? Math.max(1, Math.min(Math.floor(requested), 200)) : 60
    const requestedItems = Number(req.query.items)
    const targetItems =
      Number.isFinite(requestedItems) && requestedItems >= 1
        ? Math.min(Math.floor(requestedItems), 500)
        : req.query.limit === undefined
          ? DEFAULT_PAGE_ITEMS
          : undefined
    const page = {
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

  const resolveSessionTarget = async (id: string) => {
    const native = conversations?.resolveActiveNative(id)
    if (native) {
      return { provider: registry.get(native.provider) ?? null, sessionId: native.nativeSessionId }
    }
    return { provider: await registry.forSession(id), sessionId: id }
  }

  app.get<{ Params: { id: string } }>('/api/sessions/:id/background-terminals', auth, async (req, reply) => {
    const { provider, sessionId } = await resolveSessionTarget(req.params.id)
    if (!provider?.listBackgroundTerminals) {
      return reply.header('cache-control', 'no-store').send({ supported: false, data: [] })
    }
    try {
      const data = await provider.listBackgroundTerminals(sessionId)
      return reply.header('cache-control', 'no-store').send({ supported: true, data })
    } catch (err) {
      return notFoundOr(err, reply)
    }
  })

  app.post<{ Params: { id: string; processId: string } }>(
    '/api/sessions/:id/background-terminals/:processId/terminate',
    auth,
    async (req, reply) => {
      const { id, processId } = req.params
      if (!processId || processId.length > 160) return reply.code(400).send({ error: 'invalid_process_id' })
      const { provider, sessionId } = await resolveSessionTarget(id)
      if (!provider?.terminateBackgroundTerminal) {
        return reply.code(501).send({ error: 'background_terminals_not_supported' })
      }
      try {
        return await provider.terminateBackgroundTerminal(sessionId, processId)
      } catch (err) {
        return notFoundOr(err, reply)
      }
    },
  )
}
