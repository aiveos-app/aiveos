import type { FastifyInstance, FastifyReply } from 'fastify'
import type {
  BindBotTargetRequest,
  BotHostMode,
  CreateBotChatRequest,
  CreateBotChatResponse,
  CreateBotRequest,
  CreateBotResponse,
  IssueBotGrantResponse,
  ListBotsResponse,
  RevokeBotTokenRequest,
  RevokeBotTokenResponse,
  RotateBotTokenRequest,
  RotateBotTokenResponse,
  SessionStatus,
  UpdateBotRequest,
  UpsertBotGrantRequest,
} from '@aiveos/protocol'
import type { Config } from '../config.js'
import type { SessionMcpServer } from '../providers/types.js'
import { requireAuth } from '../routes/guards.js'
import type { BotStore } from './botStore.js'
import { BotGrantError } from './grantStore.js'
import { registerBotMcpRoutes } from './mcpHttpRoutes.js'
import { type BotLiveMirror, paginateBotSessions } from './mirror.js'
import type { BotPeerTransport } from './transport.js'

export interface BotRoutesOptions {
  hostMode: BotHostMode
  hostRunnerId: string
  mcpPath?: string
  botStore: BotStore
  mirror: BotLiveMirror
  transport: BotPeerTransport
  /**
   * Optional automated grant issuer/revoker (used on Community Hub via RunnerTunnel,
   * or locally when targetRunnerId === selfRunnerId).
   */
  issueGrantOnTarget?: (targetRunnerId: string, request: UpsertBotGrantRequest) => Promise<IssueBotGrantResponse>
  revokeGrantOnTarget?: (targetRunnerId: string, grantId: string) => Promise<void>
  /**
   * Creates an isolated Bot session on the chosen Runner with per-session MCP
   * injected directly (never touching global agent config files).
   */
  createBotSessionOnRunner?: (
    runnerId: string,
    payload: {
      botId: string
      botName: string
      botDescription?: string
      provider?: string
      model?: string
      mcp: SessionMcpServer
    },
  ) => Promise<Omit<CreateBotChatResponse, 'runnerId'>>
  deleteBotSessionOnRunner?: (runnerId: string, sessionId: string) => Promise<void>
  getBotSessionStatusesOnRunner?: (runnerId: string, sessionIds: string[]) => Promise<Record<string, SessionStatus>>
  mcpUrlForRunner?: (runnerId: string, mcpPath: string) => string
  verifyRunnerRelay?: (runnerId: string, runnerToken: string) => boolean
}

function sendError(reply: FastifyReply, status: number, error: string) {
  return reply.header('cache-control', 'no-store').code(status).send({ error })
}

export function registerBotRoutes(app: FastifyInstance, config: Config, options: BotRoutesOptions): void {
  const { botStore, mirror, transport, hostMode, hostRunnerId } = options
  const mcpPath = options.mcpPath ?? '/api/bot-mcp'
  const auth = { preHandler: requireAuth(config) }

  registerBotMcpRoutes(
    app,
    { botStore, mirror, transport, hostRunnerId, verifyRunnerRelay: options.verifyRunnerRelay },
    mcpPath,
  )

  app.get('/api/bots', auth, (_req, reply): ListBotsResponse => {
    reply.header('cache-control', 'no-store')
    return {
      hostMode,
      mcpPath,
      data: botStore.listBots(),
    }
  })

  app.post<{ Body: Partial<CreateBotRequest> }>('/api/bots', auth, (req, reply) => {
    try {
      const { bot, mcpToken } = botStore.createBot(req.body ?? {})
      const res: CreateBotResponse = { bot, mcpToken, mcpPath }
      return reply.header('cache-control', 'no-store').code(201).send(res)
    } catch (error) {
      if (error instanceof BotGrantError) return sendError(reply, error.statusCode, error.message)
      throw error
    }
  })

  app.patch<{ Params: { id: string }; Body: Partial<UpdateBotRequest> }>('/api/bots/:id', auth, (req, reply) => {
    try {
      const bot = botStore.updateBot(req.params.id, req.body ?? {})
      if (!bot) return sendError(reply, 404, 'bot_not_found')
      mirror.syncSubscriptions()
      return reply.header('cache-control', 'no-store').send({ bot })
    } catch (error) {
      if (error instanceof BotGrantError) return sendError(reply, error.statusCode, error.message)
      throw error
    }
  })

  app.post<{ Params: { id: string }; Body?: RotateBotTokenRequest }>(
    '/api/bots/:id/rotate-token',
    auth,
    (req, reply) => {
      try {
        const rotated = botStore.rotateToken(req.params.id, req.body ?? {})
        if (!rotated) return sendError(reply, 404, 'bot_not_found')
        const res: RotateBotTokenResponse = { ...rotated, mcpPath }
        return reply.header('cache-control', 'no-store').send(res)
      } catch (error) {
        if (error instanceof BotGrantError) return sendError(reply, error.statusCode, error.message)
        throw error
      }
    },
  )

  app.post<{ Params: { id: string }; Body?: RevokeBotTokenRequest }>(
    '/api/bots/:id/revoke-token',
    auth,
    (req, reply) => {
      const revoked = botStore.revokeToken(req.params.id, req.body ?? {})
      if (!revoked) return sendError(reply, 404, 'bot_not_found')
      const res: RevokeBotTokenResponse = revoked
      return reply.header('cache-control', 'no-store').send(res)
    },
  )

  app.delete<{ Params: { id: string } }>('/api/bots/:id', auth, async (req, reply) => {
    const chats = botStore.listBotChats(req.params.id)
    const targets = botStore.deleteBot(req.params.id)
    if (!targets) return sendError(reply, 404, 'bot_not_found')
    mirror.syncSubscriptions()
    const cleanups: Promise<unknown>[] = []
    const revoke = options.revokeGrantOnTarget
    if (revoke) {
      for (const target of targets) {
        cleanups.push(revoke(target.targetRunnerId, target.grantId))
      }
    }
    const deleteSession = options.deleteBotSessionOnRunner
    if (deleteSession && chats.length) {
      for (const chat of chats) {
        cleanups.push(deleteSession(chat.runnerId, chat.sessionId))
      }
    }
    if (cleanups.length) await Promise.allSettled(cleanups)
    return reply.header('cache-control', 'no-store').send({ ok: true })
  })

  app.post<{ Params: { id: string }; Body: Partial<BindBotTargetRequest> }>(
    '/api/bots/:id/targets',
    auth,
    async (req, reply) => {
      const bot = botStore.getBot(req.params.id)
      if (!bot) return sendError(reply, 404, 'bot_not_found')
      const body = req.body ?? {}
      const targetRunnerId = typeof body.targetRunnerId === 'string' ? body.targetRunnerId.trim() : ''
      if (!targetRunnerId || !body.scope || !Array.isArray(body.actions)) {
        return sendError(reply, 400, 'invalid_target_binding')
      }
      try {
        let grantId = body.grantId
        let grantToken = body.grantToken
        let scope = body.scope
        let actions = body.actions
        let expiresAt = body.expiresAt

        if (!grantToken) {
          if (!options.issueGrantOnTarget) return sendError(reply, 400, 'grant_token_required')
          const issued = await options.issueGrantOnTarget(targetRunnerId, {
            ...(grantId ? { grantId } : {}),
            botId: bot.id,
            botName: bot.name,
            botRunnerId: hostRunnerId,
            targetRunnerId,
            scope,
            actions,
            ...(expiresAt ? { expiresAt } : {}),
          })
          grantId = issued.grant.grantId
          grantToken = issued.token
          scope = issued.grant.scope
          actions = issued.grant.actions
          expiresAt = issued.grant.expiresAt
        }

        if (!grantId) return sendError(reply, 400, 'grant_id_required')
        const target = botStore.upsertTarget({
          botId: bot.id,
          grantId,
          targetRunnerId,
          targetRunnerName: body.targetRunnerName ?? transport.runnerName?.(targetRunnerId),
          grantToken,
          scope,
          actions,
          expiresAt,
        })
        mirror.syncSubscriptions()
        void mirror.refreshTarget(target.grantId)
        return reply
          .header('cache-control', 'no-store')
          .code(201)
          .send({ target, bot: botStore.getBot(bot.id) })
      } catch (error) {
        if (error instanceof BotGrantError) return sendError(reply, error.statusCode, error.message)
        throw error
      }
    },
  )

  app.delete<{ Params: { id: string; grantId: string } }>(
    '/api/bots/:id/targets/:grantId',
    auth,
    async (req, reply) => {
      const removed = botStore.removeTarget(req.params.id, req.params.grantId)
      if (!removed) return sendError(reply, 404, 'bot_target_not_found')
      mirror.syncSubscriptions()
      if (options.revokeGrantOnTarget) {
        await options.revokeGrantOnTarget(removed.targetRunnerId, removed.grantId).catch(() => {})
      }
      return reply.header('cache-control', 'no-store').send({ ok: true, bot: botStore.getBot(req.params.id) })
    },
  )

  app.get<{
    Params: { id: string }
    Querystring: {
      runnerId?: string
      status?: string
      search?: string
      limit?: string
      cursor?: string
      refresh?: string
    }
  }>('/api/bots/:id/sessions', auth, async (req, reply) => {
    if (!botStore.getBot(req.params.id)) return sendError(reply, 404, 'bot_not_found')
    const all = await mirror.listSessionsForBot(req.params.id, {
      runnerId: req.query.runnerId,
      status: req.query.status,
      search: req.query.search,
      refresh: req.query.refresh === '1',
    })
    const parsedLimit = req.query.limit !== undefined ? Number(req.query.limit) : undefined
    const page = paginateBotSessions(all, {
      ...(parsedLimit !== undefined && Number.isFinite(parsedLimit) ? { limit: parsedLimit } : {}),
      ...(req.query.cursor ? { cursor: req.query.cursor } : {}),
    })
    if (!page) return sendError(reply, 400, 'invalid_cursor')
    return reply.header('cache-control', 'no-store').send({
      data: page.items,
      total: page.total,
      hasMore: page.hasMore,
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    })
  })

  app.get<{ Params: { id: string } }>('/api/bots/:id/attention', auth, (req, reply) => {
    if (!botStore.getBot(req.params.id)) return sendError(reply, 404, 'bot_not_found')
    return reply.header('cache-control', 'no-store').send({ data: mirror.getAttentionItems(req.params.id) })
  })

  app.get('/api/bots/attention', auth, (_req, reply) => {
    return reply.header('cache-control', 'no-store').send({ data: mirror.getAttentionItems() })
  })

  app.get<{ Params: { id: string } }>('/api/bots/:id/chats', auth, async (req, reply) => {
    if (!botStore.getBot(req.params.id)) return sendError(reply, 404, 'bot_not_found')
    const chats = botStore.listBotChats(req.params.id)
    const getStatuses = options.getBotSessionStatusesOnRunner
    if (!getStatuses || !chats.length) {
      return reply.header('cache-control', 'no-store').send({ data: chats })
    }
    const idsByRunner = new Map<string, string[]>()
    for (const chat of chats) {
      const list = idsByRunner.get(chat.runnerId)
      if (list) list.push(chat.sessionId)
      else idsByRunner.set(chat.runnerId, [chat.sessionId])
    }
    const statusMaps = await Promise.all(
      [...idsByRunner.entries()].map(async ([runnerId, sessionIds]) => {
        const statuses = await getStatuses(runnerId, sessionIds).catch((): Record<string, SessionStatus> => ({}))
        return [runnerId, statuses] as const
      }),
    )
    const byRunner = new Map(statusMaps)
    const enriched = chats.map((chat) => {
      const status = byRunner.get(chat.runnerId)?.[chat.sessionId]
      return status ? { ...chat, status } : chat
    })
    return reply.header('cache-control', 'no-store').send({ data: enriched })
  })

  app.post<{ Params: { id: string }; Body: Partial<CreateBotChatRequest> }>(
    '/api/bots/:id/chat',
    auth,
    async (req, reply) => {
      const bot = botStore.getBot(req.params.id)
      if (!bot) return sendError(reply, 404, 'bot_not_found')
      if (!bot.enabled) return sendError(reply, 409, 'bot_disabled')
      if (!options.createBotSessionOnRunner || !options.mcpUrlForRunner) {
        return sendError(reply, 501, 'bot_chat_unavailable')
      }
      const targetRunnerId =
        typeof req.body?.runnerId === 'string' && req.body.runnerId.trim() ? req.body.runnerId.trim() : hostRunnerId
      const sessionToken = botStore.issueSessionToken(bot.id, targetRunnerId)
      const mcp: SessionMcpServer = {
        name: 'aiveos-bot',
        url: options.mcpUrlForRunner(targetRunnerId, mcpPath),
        headers: { Authorization: `Bearer ${sessionToken}` },
      }
      try {
        const created = await options.createBotSessionOnRunner(targetRunnerId, {
          botId: bot.id,
          botName: bot.name,
          botDescription: bot.description,
          provider: typeof req.body?.provider === 'string' && req.body.provider ? req.body.provider : undefined,
          model: typeof req.body?.model === 'string' && req.body.model ? req.body.model : undefined,
          mcp,
        })
        botStore.bindSessionToken(sessionToken, created.session.id)
        const botSession = botStore.recordBotChat({
          sessionId: created.session.id,
          botId: bot.id,
          runnerId: targetRunnerId,
          provider: created.session.provider,
          title: created.session.title,
          cwd: created.session.cwd,
        })
        const res: CreateBotChatResponse = {
          session: created.session,
          botSession: { ...botSession, status: created.session.status },
          runnerId: targetRunnerId,
        }
        return reply.header('cache-control', 'no-store').code(201).send(res)
      } catch (error) {
        botStore.revokeSessionToken(sessionToken)
        throw error
      }
    },
  )

  app.delete<{ Params: { id: string; sessionId: string } }>(
    '/api/bots/:id/chats/:sessionId',
    auth,
    async (req, reply) => {
      const { id, sessionId } = req.params
      const chats = botStore.listBotChats(id)
      const existing = chats.find((c) => c.sessionId === sessionId)
      if (!existing) return sendError(reply, 404, 'bot_chat_not_found')
      botStore.removeBotChat(id, sessionId)
      if (options.deleteBotSessionOnRunner) {
        await options.deleteBotSessionOnRunner(existing.runnerId, sessionId).catch(() => {})
      }
      return reply.header('cache-control', 'no-store').send({ ok: true })
    },
  )
}
