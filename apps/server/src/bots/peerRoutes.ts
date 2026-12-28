import type { FastifyInstance } from 'fastify'
import type { BotPeerApprovalItem, BotPeerSessionItem, Transcript, UpsertBotGrantRequest } from '@aiveos/protocol'
import type { Config } from '../config.js'
import type { ConversationService } from '../conversations/service.js'
import type { FirstTurnLessons } from '../memory/lessons.js'
import { registry } from '../providers/registry.js'
import type { SessionUnread } from '../providers/sessionUnread.js'
import type { SessionMcpServer } from '../providers/types.js'
import { requireAuth } from '../routes/guards.js'
import { BotGrantError, type BotGrantStore } from './grantStore.js'
import { registerBotMcpRelayRoutes } from './hubMcpRelay.js'
import { registerBotPeerActionRoutes } from './peerActionRoutes.js'
import { registerBotPeerInspectRoutes } from './peerInspectRoutes.js'
import type { BotPeerRuntime } from './peerRuntime.js'
import {
  compactTranscriptForBot,
  createIsolatedBotSession,
  DEFAULT_HUMAN_GUARD_MS,
  DEFAULT_MAX_CHARS,
  DEFAULT_TAIL_TURNS,
  deleteIsolatedBotSession,
  isPeerEventKind,
  listAllLocalSessions,
  MAX_TAIL_TURNS,
  PEER_EVENT_KINDS,
  readGrantFromBody,
  resolveBotSessionStatuses,
  resolveSessionSummary,
  sendBotPeerError,
  type CreateIsolatedBotSessionInput,
} from './peerTranscript.js'

export {
  compactTranscriptForBot,
  createIsolatedBotSession,
  deleteIsolatedBotSession,
  isPeerEventKind,
  PEER_EVENT_KINDS,
  resolveBotSessionStatuses,
  type CreateIsolatedBotSessionInput,
}

export interface BotPeerRoutesOptions {
  runnerId: string
  grantStore: BotGrantStore
  botRuntime: BotPeerRuntime
  conversations?: ConversationService
  lessonRecall?: FirstTurnLessons
  sessionUnread?: SessionUnread
  humanActiveGuardMs?: number
}

export function registerBotPeerRoutes(app: FastifyInstance, config: Config, options: BotPeerRoutesOptions): void {
  const { runnerId, grantStore, botRuntime, conversations, lessonRecall } = options
  const envGuard = Number(process.env.AIVEOS_BOT_HUMAN_GUARD_MS)
  const humanActiveGuardMs =
    options.humanActiveGuardMs ?? (Number.isFinite(envGuard) && envGuard >= 0 ? envGuard : DEFAULT_HUMAN_GUARD_MS)

  const auth = { preHandler: requireAuth(config) }

  // --------------------------------------------------- grant management (authenticated workbench / Hub)

  app.get('/api/bot-grants', auth, (_req, reply) => {
    reply.header('cache-control', 'no-store')
    return { runnerId, data: grantStore.listGrants() }
  })

  app.post<{ Body: Partial<UpsertBotGrantRequest> }>('/api/bot-grants', auth, (req, reply) => {
    try {
      const issued = grantStore.issueGrant({
        ...req.body,
        targetRunnerId: req.body?.targetRunnerId || runnerId,
      })
      return reply.header('cache-control', 'no-store').code(201).send(issued)
    } catch (error) {
      if (error instanceof BotGrantError) return sendBotPeerError(reply, error.statusCode, error.message)
      throw error
    }
  })

  app.delete<{ Params: { grantId: string } }>('/api/bot-grants/:grantId', auth, (req, reply) => {
    const revoked = grantStore.revokeGrant(req.params.grantId)
    if (!revoked) return sendBotPeerError(reply, 404, 'bot_grant_not_found')
    return reply.header('cache-control', 'no-store').send({ ok: true })
  })

  app.get<{ Querystring: { limit?: string } }>('/api/bot-audit', auth, (req, reply) => {
    const limit = Number(req.query.limit)
    reply.header('cache-control', 'no-store')
    return { data: grantStore.listAudit(Number.isFinite(limit) ? limit : 100) }
  })

  // --------------------------------------------------- isolated Bot dedicated sessions (workbench / Hub)

  app.post<{
    Body: {
      botId?: string
      botName?: string
      botDescription?: string
      provider?: string
      model?: string
      mcp?: SessionMcpServer
    }
  }>('/api/bot-sessions', auth, async (req, reply) => {
    const body = req.body ?? {}
    const botId = typeof body.botId === 'string' ? body.botId.trim() : ''
    const botName = typeof body.botName === 'string' ? body.botName.trim() : ''
    const mcp = body.mcp
    if (!botId || !botName || !mcp?.name || !mcp?.url) {
      return sendBotPeerError(reply, 400, 'invalid_bot_session_request')
    }
    try {
      const result = await createIsolatedBotSession(config, options, {
        botId,
        botName,
        botDescription: typeof body.botDescription === 'string' ? body.botDescription : undefined,
        provider: typeof body.provider === 'string' && body.provider ? body.provider : undefined,
        model: typeof body.model === 'string' && body.model ? body.model : undefined,
        mcp,
      })
      return reply.header('cache-control', 'no-store').code(201).send(result)
    } catch (error) {
      const status =
        typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500
      if (status < 500) return sendBotPeerError(reply, status, (error as Error).message)
      throw error
    }
  })

  app.post<{ Body: { sessionIds?: unknown } }>('/api/bot-sessions/statuses', auth, async (req, reply) => {
    const raw = req.body?.sessionIds
    const sessionIds = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : []
    const statuses = await resolveBotSessionStatuses(sessionIds, { botRuntime, conversations })
    return reply.header('cache-control', 'no-store').send({ statuses })
  })

  app.delete<{ Params: { sessionId: string } }>('/api/bot-sessions/:sessionId', auth, async (req, reply) => {
    await deleteIsolatedBotSession(grantStore, req.params.sessionId)
    options.sessionUnread?.set(req.params.sessionId, false)
    return reply.header('cache-control', 'no-store').send({ ok: true })
  })

  // --------------------------------------------------- isolated bot-peer read plane (Grant Token only)

  app.post('/api/bot-peer/sessions', { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const grant = readGrantFromBody(grantStore, req.body, reply)
    if (!grant) return
    if (!grantStore.hasAction(grant, 'observe')) return sendBotPeerError(reply, 403, 'bot_action_forbidden')

    const allowedIds = new Set(grant.scope.sessions)
    const sessions = await listAllLocalSessions(conversations, grantStore, config.stateDir)
    const byId = new Map(sessions.map((s) => [s.id, s]))

    const items: BotPeerSessionItem[] = []
    for (const sessionId of allowedIds) {
      const summary = byId.get(sessionId) ?? (await resolveSessionSummary(sessionId, conversations))
      if (!summary) continue
      const liveStatus = botRuntime.liveStatus(sessionId) ?? summary.status
      const pendingApprovals = botRuntime.pendingApprovalsForSession(sessionId).length
      const lastHumanAt = botRuntime.lastHumanActivity(sessionId)
      items.push({
        runnerId,
        sessionId: summary.id,
        title: summary.title,
        provider: summary.provider,
        cwd: summary.cwd,
        status: liveStatus,
        updatedAt: summary.updatedAt,
        pendingApprovals,
        ...(lastHumanAt ? { lastHumanAt } : {}),
        ...(summary.preview ? { preview: summary.preview } : {}),
      })
    }

    return reply.header('cache-control', 'no-store').send({ runnerId, data: items })
  })

  app.post<{ Body: { grantToken?: string; sessionId?: string } }>(
    '/api/bot-peer/approvals',
    { bodyLimit: 64 * 1024 },
    async (req, reply) => {
      const grant = readGrantFromBody(grantStore, req.body, reply)
      if (!grant) return
      if (!grantStore.hasAction(grant, 'observe')) return sendBotPeerError(reply, 403, 'bot_action_forbidden')

      const allowedIds = new Set(grant.scope.sessions)
      const filterSession = typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined
      if (filterSession && !allowedIds.has(filterSession)) return sendBotPeerError(reply, 403, 'bot_session_forbidden')

      const approvals = botRuntime.pendingApprovals().filter((item) => {
        if (!allowedIds.has(item.threadId)) return false
        if (filterSession && item.threadId !== filterSession) return false
        return true
      })

      const data: BotPeerApprovalItem[] = approvals.map((item) => ({
        runnerId,
        requestId: item.requestId,
        threadId: item.threadId,
        title: item.title,
        type: item.type,
        ...(item.detail ? { detail: item.detail } : {}),
        ...(item.reason !== undefined ? { reason: item.reason } : {}),
        ...(item.questions ? { questions: item.questions } : {}),
      }))
      return reply.header('cache-control', 'no-store').send({ runnerId, data })
    },
  )

  app.post<{
    Body: { grantToken?: string; sessionId?: string; tailTurns?: number; maxChars?: number; cursor?: string }
  }>('/api/bot-peer/transcript', { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const grant = readGrantFromBody(grantStore, req.body, reply)
    if (!grant) return
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : ''
    if (!sessionId) return sendBotPeerError(reply, 400, 'session_id_required')
    if (!grantStore.allowsSession(grant, sessionId, 'read'))
      return sendBotPeerError(reply, 403, 'bot_session_forbidden')

    const tailTurns = typeof req.body?.tailTurns === 'number' ? req.body.tailTurns : DEFAULT_TAIL_TURNS
    const maxChars = typeof req.body?.maxChars === 'number' ? req.body.maxChars : DEFAULT_MAX_CHARS
    const page = {
      limit: Math.max(1, Math.min(Math.floor(tailTurns), MAX_TAIL_TURNS)),
      ...(typeof req.body?.cursor === 'string' && req.body.cursor ? { cursor: req.body.cursor } : {}),
    }

    let transcript: Transcript | null = null
    if (conversations?.get(sessionId)) {
      transcript = await conversations.transcript(sessionId, page)
    } else {
      const provider = await registry.forSession(sessionId)
      if (!provider) return sendBotPeerError(reply, 404, 'session_not_found')
      transcript = await provider.getTranscript(sessionId, page)
    }
    if (!transcript) return sendBotPeerError(reply, 404, 'session_not_found')

    grantStore.recordAudit(grant.grantId, grant.botId, 'peer.read_session', sessionId, {
      tailTurns: page.limit,
    })
    return reply
      .header('cache-control', 'no-store')
      .send(compactTranscriptForBot(runnerId, transcript, tailTurns, maxChars))
  })

  registerBotMcpRelayRoutes(app)
  registerBotPeerInspectRoutes(app, config, {
    runnerId,
    grantStore,
    botRuntime,
    conversations,
  })
  registerBotPeerActionRoutes(app, config, {
    runnerId,
    grantStore,
    botRuntime,
    conversations,
    lessonRecall,
    humanActiveGuardMs,
  })
}
