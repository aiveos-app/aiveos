import crypto from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type {
  AgentEvent,
  AgentItem,
  ApprovalPolicy,
  BotGrantSummary,
  BotPeerApprovalItem,
  BotPeerCreateSessionRequest,
  BotPeerCreateSessionResponse,
  BotPeerSendRequest,
  BotPeerSendResponse,
  BotPeerSessionItem,
  BotPeerTranscriptItem,
  BotPeerTranscriptSummary,
  BotPeerTranscriptTurn,
  SandboxMode,
  SessionStatus,
  SessionSummary,
  Transcript,
  UpsertBotGrantRequest,
} from '@aiveos/protocol'
import type { Config } from '../config.js'
import type { ConversationService } from '../conversations/service.js'
import { resolveDirectory, workspaceAccessRoots, WorkspaceError } from '../files/workspace.js'
import type { FirstTurnLessons } from '../memory/lessons.js'
import { registry } from '../providers/registry.js'
import type { SessionUnread } from '../providers/sessionUnread.js'
import type { SessionMcpServer } from '../providers/types.js'
import { requireAuth } from '../routes/guards.js'
import { BotGrantError, type BotGrantStore } from './grantStore.js'
import type { BotPeerRuntime } from './peerRuntime.js'
import { ensureBotWorkspace, isBotWorkspacePath } from './workspace.js'

const DEFAULT_HUMAN_GUARD_MS = 60_000
const DEFAULT_TAIL_TURNS = 3
const MAX_TAIL_TURNS = 20
const DEFAULT_MAX_CHARS = 12_000
const MAX_CHARS = 40_000
const MAX_SEND_TEXT = 32_000
const VALID_SANDBOXES = new Set<SandboxMode>(['read-only', 'workspace-write', 'danger-full-access'])
const VALID_POLICIES = new Set<ApprovalPolicy>(['untrusted', 'on-request', 'never', 'auto', 'accept-edits', 'plan'])
const SANDBOX_RANK: Record<SandboxMode, number> = {
  'read-only': 0,
  'workspace-write': 1,
  'danger-full-access': 2,
}
const APPROVAL_RANK: Record<ApprovalPolicy, number> = {
  plan: 0,
  untrusted: 1,
  'on-request': 2,
  'accept-edits': 3,
  auto: 4,
  never: 5,
}

export const PEER_EVENT_KINDS: ReadonlySet<AgentEvent['kind']> = new Set<AgentEvent['kind']>([
  'session.status',
  'approval.requested',
  'approval.resolved',
  'turn.completed',
  'thread.title',
])

export function isPeerEventKind(kind: string): kind is AgentEvent['kind'] {
  return PEER_EVENT_KINDS.has(kind as AgentEvent['kind'])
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

function peerEventThreadId(event: AgentEvent): string | undefined {
  if (event.kind === 'approval.requested') return event.approval.threadId
  if ('threadId' in event && typeof event.threadId === 'string') return event.threadId
  return undefined
}

function summarizeItem(item: AgentItem): BotPeerTranscriptItem | undefined {
  switch (item.kind) {
    case 'message':
      return {
        kind: 'message',
        role: item.role,
        text: item.text,
      }
    case 'command':
      return {
        kind: 'command',
        command: item.command,
        exitCode: item.exitCode ?? null,
        status: item.status,
        ...(item.output ? { text: item.output.slice(0, 1500) } : {}),
      }
    case 'fileChange':
      return {
        kind: 'fileChange',
        status: item.status,
        files: item.changes.map((c) => `${c.kind}:${c.path}`).slice(0, 40),
      }
    case 'mcpTool':
      return {
        kind: 'mcpTool',
        status: item.status,
        text: `${item.server}.${item.tool}`,
      }
    case 'reasoning':
      return item.summary.length
        ? {
            kind: 'reasoning',
            text: item.summary.join('\n').slice(0, 600),
          }
        : undefined
    default:
      return undefined
  }
}

export function compactTranscriptForBot(
  runnerId: string,
  transcript: Transcript,
  tailTurns = DEFAULT_TAIL_TURNS,
  maxChars = DEFAULT_MAX_CHARS,
): BotPeerTranscriptSummary {
  const safeTail = Math.max(1, Math.min(Math.floor(tailTurns), MAX_TAIL_TURNS))
  const safeChars = Math.max(500, Math.min(Math.floor(maxChars), MAX_CHARS))
  const slice = transcript.turns.slice(-safeTail)
  const turns: BotPeerTranscriptTurn[] = []
  let budget = safeChars
  let truncated = transcript.turns.length > slice.length

  for (const turn of slice) {
    const compactedItems: BotPeerTranscriptItem[] = []
    for (const rawItem of turn.items) {
      const item = summarizeItem(rawItem)
      if (!item) continue
      if (item.text) {
        if (budget <= 0) {
          truncated = true
          break
        }
        if (item.text.length > budget) {
          item.text = `${item.text.slice(0, Math.max(0, budget - 16))}…[truncated]`
          budget = 0
          truncated = true
        } else {
          budget -= item.text.length
        }
      }
      compactedItems.push(item)
    }
    turns.push({ id: turn.id, status: turn.status, items: compactedItems })
    if (budget <= 0) break
  }

  return {
    runnerId,
    sessionId: transcript.session.id,
    title: transcript.session.title,
    provider: transcript.session.provider,
    status: transcript.session.status,
    turns,
    ...(transcript.hasMore ? { hasMore: true } : {}),
    ...(transcript.nextCursor ? { nextCursor: transcript.nextCursor } : {}),
    ...(truncated ? { truncated: true } : {}),
  }
}

async function listAllLocalSessions(
  conversations?: ConversationService,
  grantStore?: BotGrantStore,
  stateDir?: string,
): Promise<SessionSummary[]> {
  const lists = await Promise.all(
    registry.list().map((provider) =>
      provider
        .listSessions({ limit: 200, archived: false })
        .then((data) => {
          for (const session of data) registry.bind(provider.id, session.id)
          return data
        })
        .catch(() => [] as SessionSummary[]),
    ),
  )
  const native = lists.flat().sort((a, b) => b.updatedAt - a.updatedAt)
  const merged = conversations?.mergeList(native, { provider: 'all', archived: false }) ?? native
  return merged.filter((item) => !grantStore?.isBotSession(item.id) && !isBotWorkspacePath(stateDir, item.cwd))
}

async function resolveSessionSummary(
  sessionId: string,
  conversations?: ConversationService,
): Promise<SessionSummary | undefined> {
  const managed = conversations?.get(sessionId)
  if (managed && !managed.deleted) return managed.summary
  const provider = await registry.forSession(sessionId)
  if (!provider) return undefined
  return (await provider.getSession(sessionId).catch(() => null)) ?? undefined
}

function sendError(reply: FastifyReply, status: number, error: string) {
  return reply.header('cache-control', 'no-store').code(status).send({ error })
}

function readGrantFromBody(grantStore: BotGrantStore, body: unknown, reply: FastifyReply): BotGrantSummary | undefined {
  const token = (body as { grantToken?: unknown } | undefined)?.grantToken
  const grant = grantStore.verifyToken(token)
  if (!grant) {
    sendError(reply, 401, 'invalid_bot_grant')
    return undefined
  }
  return grant
}

export interface CreateIsolatedBotSessionInput {
  botId: string
  botName: string
  botDescription?: string
  provider?: string
  model?: string
  mcp: SessionMcpServer
}

export async function createIsolatedBotSession(
  config: Config,
  options: Pick<BotPeerRoutesOptions, 'runnerId' | 'grantStore' | 'conversations'>,
  input: CreateIsolatedBotSessionInput,
) {
  const { runnerId, grantStore, conversations } = options
  const provider = registry.get(input.provider ?? '') ?? registry.default
  if (!provider) throw Object.assign(new Error('provider_unavailable'), { statusCode: 503 })
  if (!config.stateDir) throw Object.assign(new Error('state_dir_unavailable'), { statusCode: 503 })

  const cwd = ensureBotWorkspace(config.stateDir, {
    botId: input.botId,
    botName: input.botName,
    botDescription: input.botDescription,
    mcp: input.mcp,
  })

  const created = await provider.createSession({
    cwd,
    model: input.model,
    sandbox: 'read-only',
    approvalPolicy: 'on-request',
    mcpServer: input.mcp,
  })
  registry.bind(provider.id, created.id)
  const registered = conversations?.register(provider, created) ?? created
  const title = input.botName
  if (conversations?.get(registered.id)) {
    conversations.updateMetadata(registered.id, { title })
  } else {
    await provider.renameSession(registered.id, title).catch(() => {})
  }

  const botSession = grantStore.registerBotSession({
    sessionId: registered.id,
    botId: input.botId,
    botName: input.botName,
    runnerId,
    provider: registered.provider,
    title,
    cwd,
    mcp: input.mcp,
  })

  return {
    session: {
      id: registered.id,
      provider: registered.provider,
      title,
      cwd,
      status: registered.status,
      updatedAt: registered.updatedAt,
    },
    botSession: {
      sessionId: botSession.sessionId,
      botId: botSession.botId,
      botName: botSession.botName,
      runnerId: botSession.runnerId,
      provider: botSession.provider,
      title: botSession.title,
      cwd: botSession.cwd,
      createdAt: botSession.createdAt,
      updatedAt: botSession.updatedAt,
    },
  }
}

export async function deleteIsolatedBotSession(grantStore: BotGrantStore, sessionId: string): Promise<void> {
  grantStore.removeBotSession(sessionId)
  const provider = await registry.forSession(sessionId).catch(() => undefined)
  if (provider) {
    await provider.deleteSession(sessionId).catch(() => {})
  }
}

export async function resolveBotSessionStatuses(
  sessionIds: string[],
  options: Pick<BotPeerRoutesOptions, 'botRuntime' | 'conversations'>,
): Promise<Record<string, SessionStatus>> {
  const { botRuntime, conversations } = options
  const uniqueIds = [...new Set(sessionIds.filter((id) => typeof id === 'string' && id.trim().length > 0))].slice(
    0,
    200,
  )
  const entries = await Promise.all(
    uniqueIds.map(async (sessionId): Promise<[string, SessionStatus] | undefined> => {
      const live = botRuntime.liveStatus(sessionId)
      if (live) return [sessionId, live]
      const managed = conversations?.get(sessionId)
      if (managed && !managed.deleted) return [sessionId, managed.summary.status]
      const provider = registry.forThread(sessionId)
      if (provider) {
        const summary = await provider.getSession(sessionId).catch(() => null)
        if (summary?.status) return [sessionId, summary.status]
      }
      return [sessionId, 'idle']
    }),
  )
  const statuses: Record<string, SessionStatus> = {}
  for (const entry of entries) {
    if (entry) statuses[entry[0]] = entry[1]
  }
  return statuses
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
      if (error instanceof BotGrantError) return sendError(reply, error.statusCode, error.message)
      throw error
    }
  })

  app.delete<{ Params: { grantId: string } }>('/api/bot-grants/:grantId', auth, (req, reply) => {
    const revoked = grantStore.revokeGrant(req.params.grantId)
    if (!revoked) return sendError(reply, 404, 'bot_grant_not_found')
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
      return sendError(reply, 400, 'invalid_bot_session_request')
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
      if (status < 500) return sendError(reply, status, (error as Error).message)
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

  // --------------------------------------------------- isolated bot-peer data plane (Grant Token only)

  app.post('/api/bot-peer/sessions', { bodyLimit: 64 * 1024 }, async (req, reply) => {
    const grant = readGrantFromBody(grantStore, req.body, reply)
    if (!grant) return
    if (!grantStore.hasAction(grant, 'observe')) return sendError(reply, 403, 'bot_action_forbidden')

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
      if (!grantStore.hasAction(grant, 'observe')) return sendError(reply, 403, 'bot_action_forbidden')

      const allowedIds = new Set(grant.scope.sessions)
      const filterSession = typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined
      if (filterSession && !allowedIds.has(filterSession)) return sendError(reply, 403, 'bot_session_forbidden')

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
    if (!sessionId) return sendError(reply, 400, 'session_id_required')
    if (!grantStore.allowsSession(grant, sessionId, 'read')) return sendError(reply, 403, 'bot_session_forbidden')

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
      if (!provider) return sendError(reply, 404, 'session_not_found')
      transcript = await provider.getTranscript(sessionId, page)
    }
    if (!transcript) return sendError(reply, 404, 'session_not_found')

    grantStore.recordAudit(grant.grantId, grant.botId, 'peer.read_session', sessionId, {
      tailTurns: page.limit,
    })
    return reply
      .header('cache-control', 'no-store')
      .send(compactTranscriptForBot(runnerId, transcript, tailTurns, maxChars))
  })

  app.post<{ Body: Partial<BotPeerSendRequest> }>(
    '/api/bot-peer/send',
    { bodyLimit: 128 * 1024 },
    async (req, reply) => {
      const grant = readGrantFromBody(grantStore, req.body, reply)
      if (!grant) return
      const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : ''
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
      const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : ''
      const mode = req.body?.mode === 'queue' ? 'queue' : 'if_idle'
      if (!sessionId || !text || text.length > MAX_SEND_TEXT || !idempotencyKey || idempotencyKey.length > 128) {
        return sendError(reply, 400, 'invalid_bot_send_request')
      }
      if (!grantStore.allowsSession(grant, sessionId, 'send')) return sendError(reply, 403, 'bot_session_forbidden')

      const summary = await resolveSessionSummary(sessionId, conversations)
      if (!summary) return sendError(reply, 404, 'session_not_found')
      if (summary.archived) {
        const blocked: BotPeerSendResponse = {
          ok: false,
          blocked: 'session_archived',
          reason: '目标会话已归档，请先在工作台恢复后再发送消息。',
        }
        return reply.header('cache-control', 'no-store').send(blocked)
      }

      // 1. Anti-collision: never bypass pending approvals or userInput requests.
      const liveStatus = botRuntime.liveStatus(sessionId) ?? summary.status
      const pending = botRuntime.pendingApprovalsForSession(sessionId)[0]
      if (pending || liveStatus === 'waitingApproval' || liveStatus === 'waitingInput') {
        const blocked: BotPeerSendResponse = {
          ok: false,
          blocked: 'waiting_human',
          reason: '目标会话当前正在等待人工审批或回答问题，Bot 不得越权插队。',
          ...(pending ? { approval: pending } : {}),
        }
        grantStore.recordAudit(grant.grantId, grant.botId, 'peer.send_blocked', sessionId, { blocked: 'waiting_human' })
        return reply.header('cache-control', 'no-store').send(blocked)
      }

      // 2. Anti-collision: yield when the human just sent a message in `if_idle` mode.
      const lastHumanAt = botRuntime.lastHumanActivity(sessionId)
      if (mode === 'if_idle' && lastHumanAt && Date.now() - lastHumanAt < humanActiveGuardMs) {
        const blocked: BotPeerSendResponse = {
          ok: false,
          blocked: 'human_active',
          reason: '你刚刚手动操作过该会话，已避让以防冲突；如需排队请显式使用 mode=queue。',
        }
        grantStore.recordAudit(grant.grantId, grant.botId, 'peer.send_blocked', sessionId, { blocked: 'human_active' })
        return reply.header('cache-control', 'no-store').send(blocked)
      }

      const currentSandbox = summary.sandbox && VALID_SANDBOXES.has(summary.sandbox) ? summary.sandbox : undefined
      const currentApproval =
        summary.approvalPolicy && VALID_POLICIES.has(summary.approvalPolicy) ? summary.approvalPolicy : undefined
      const requestedSandbox = req.body?.sandbox && VALID_SANDBOXES.has(req.body.sandbox) ? req.body.sandbox : undefined
      const requestedApproval =
        req.body?.approvalPolicy && VALID_POLICIES.has(req.body.approvalPolicy) ? req.body.approvalPolicy : undefined

      // Inherit the target session's existing permissions (including full-access if the user
      // already enabled it there), but block any explicit privilege elevation without user confirmation.
      const baselineSandbox: SandboxMode = currentSandbox ?? 'workspace-write'
      const baselineApproval: ApprovalPolicy = currentApproval ?? 'on-request'
      const sandboxElevated = Boolean(
        requestedSandbox && SANDBOX_RANK[requestedSandbox] > SANDBOX_RANK[baselineSandbox],
      )
      const approvalElevated = Boolean(
        requestedApproval && APPROVAL_RANK[requestedApproval] > APPROVAL_RANK[baselineApproval],
      )
      if (sandboxElevated || approvalElevated) {
        const blocked: BotPeerSendResponse = {
          ok: false,
          blocked: 'elevation_requires_human',
          reason: `目标会话当前权限为 ${baselineSandbox}/${baselineApproval}，提权到 ${requestedSandbox ?? baselineSandbox}/${requestedApproval ?? baselineApproval} 需要用户在目标会话中手动确认。`,
        }
        grantStore.recordAudit(grant.grantId, grant.botId, 'peer.send_blocked', sessionId, {
          blocked: 'elevation_requires_human',
          from: { sandbox: baselineSandbox, approvalPolicy: baselineApproval },
          requested: { sandbox: requestedSandbox, approvalPolicy: requestedApproval },
        })
        return reply.header('cache-control', 'no-store').send(blocked)
      }

      const sandbox = requestedSandbox ?? currentSandbox
      const safeApprovalPolicy: ApprovalPolicy | undefined = requestedApproval ?? currentApproval

      const targetProviderId =
        typeof req.body?.provider === 'string' && req.body.provider ? req.body.provider : summary.provider
      const input = [{ type: 'text' as const, text }]

      if (conversations?.supports(targetProviderId)) {
        const keyHash = crypto
          .createHash('sha256')
          .update(`${grant.grantId}:${idempotencyKey}`)
          .digest('hex')
          .slice(0, 24)
        const clientMessageId = `bot_${grant.botId.slice(0, 24)}_${keyHash}`
        const operation = await conversations.enqueue({
          type: 'conversation.send',
          threadId: sessionId,
          clientMessageId,
          target: {
            provider: targetProviderId,
            ...(typeof req.body?.model === 'string' && req.body.model
              ? { model: req.body.model }
              : summary.model
                ? { model: summary.model }
                : {}),
          },
          input,
          ...(sandbox ? { sandbox } : {}),
          ...(safeApprovalPolicy ? { approvalPolicy: safeApprovalPolicy } : {}),
        })
        grantStore.recordAudit(grant.grantId, grant.botId, 'peer.send_message', sessionId, {
          operationId: operation.id,
          mode,
          textPreview: text.slice(0, 120),
        })
        const response: BotPeerSendResponse = {
          ok: true,
          dispatched: true,
          operationId: operation.id,
          queuePosition: operation.queuePosition,
          sessionId,
        }
        return reply.header('cache-control', 'no-store').send(response)
      }

      const provider = registry.get(targetProviderId) ?? (await registry.forSession(sessionId))
      if (!provider) return sendError(reply, 503, 'provider_unavailable')
      const opts = {
        ...(typeof req.body?.model === 'string' && req.body.model ? { model: req.body.model } : {}),
        ...(sandbox ? { sandbox } : {}),
        ...(safeApprovalPolicy ? { approvalPolicy: safeApprovalPolicy } : {}),
      }
      const { turnId } = await (lessonRecall
        ? lessonRecall.startTurn(provider, sessionId, input, opts)
        : provider.startTurn(sessionId, input, opts))
      grantStore.recordAudit(grant.grantId, grant.botId, 'peer.send_message', sessionId, {
        turnId,
        mode,
        textPreview: text.slice(0, 120),
      })
      const response: BotPeerSendResponse = {
        ok: true,
        dispatched: true,
        operationId: turnId,
        sessionId,
      }
      return reply.header('cache-control', 'no-store').send(response)
    },
  )

  app.post<{ Body: Partial<BotPeerCreateSessionRequest> }>(
    '/api/bot-peer/create-session',
    { bodyLimit: 128 * 1024 },
    async (req, reply) => {
      const grant = readGrantFromBody(grantStore, req.body, reply)
      if (!grant) return
      const rawCwd = typeof req.body?.cwd === 'string' ? req.body.cwd.trim() : ''
      if (!rawCwd) return sendError(reply, 400, 'cwd_required')

      let resolvedCwd: string
      try {
        resolvedCwd = await resolveDirectory(
          workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess),
          rawCwd,
        )
      } catch (err) {
        if (err instanceof WorkspaceError) return sendError(reply, err.status, err.message)
        throw err
      }
      if (!grantStore.allowsProject(grant, resolvedCwd, 'create')) {
        return sendError(reply, 403, 'bot_project_forbidden')
      }

      const provider = registry.get(req.body?.provider ?? '') ?? registry.default
      if (!provider) return sendError(reply, 503, 'provider_unavailable')

      const rawSandbox = req.body?.sandbox && VALID_SANDBOXES.has(req.body.sandbox) ? req.body.sandbox : undefined
      const sandbox: SandboxMode | undefined = rawSandbox === 'danger-full-access' ? 'workspace-write' : rawSandbox
      const rawPolicy =
        req.body?.approvalPolicy && VALID_POLICIES.has(req.body.approvalPolicy) ? req.body.approvalPolicy : 'on-request'
      const safePolicy: ApprovalPolicy = rawPolicy === 'never' ? 'on-request' : rawPolicy

      const created = await provider.createSession({
        cwd: resolvedCwd,
        model: typeof req.body?.model === 'string' ? req.body.model : undefined,
        sandbox,
        approvalPolicy: safePolicy,
      })
      registry.bind(provider.id, created.id)
      lessonRecall?.register(provider, created, resolvedCwd)
      const registered = conversations?.register(provider, created) ?? created

      // Automatically include newly created session inside the same grant so the Bot can track it.
      grantStore.addSessionToGrant(grant.grantId, registered.id)

      let dispatched = false
      const initialPrompt = typeof req.body?.initialPrompt === 'string' ? req.body.initialPrompt.trim() : ''
      if (initialPrompt && initialPrompt.length <= MAX_SEND_TEXT) {
        const input = [{ type: 'text' as const, text: initialPrompt }]
        if (conversations?.supports(provider.id)) {
          await conversations.enqueue({
            type: 'conversation.send',
            threadId: registered.id,
            clientMessageId: `bot_init_${crypto.randomBytes(12).toString('hex')}`,
            target: {
              provider: provider.id,
              ...(typeof req.body?.model === 'string' && req.body.model ? { model: req.body.model } : {}),
            },
            input,
            ...(sandbox ? { sandbox } : {}),
            approvalPolicy: safePolicy,
          })
        } else {
          await (lessonRecall
            ? lessonRecall.startTurn(provider, registered.id, input, {
                ...(typeof req.body?.model === 'string' && req.body.model ? { model: req.body.model } : {}),
                ...(sandbox ? { sandbox } : {}),
                approvalPolicy: safePolicy,
              })
            : provider.startTurn(registered.id, input, {
                ...(typeof req.body?.model === 'string' && req.body.model ? { model: req.body.model } : {}),
                ...(sandbox ? { sandbox } : {}),
                approvalPolicy: safePolicy,
              }))
        }
        dispatched = true
      }

      grantStore.recordAudit(grant.grantId, grant.botId, 'peer.create_session', registered.id, {
        cwd: resolvedCwd,
        provider: provider.id,
        dispatched,
      })

      const response: BotPeerCreateSessionResponse = {
        session: {
          runnerId,
          sessionId: registered.id,
          title: registered.title,
          provider: registered.provider,
          cwd: registered.cwd,
          status: botRuntime.liveStatus(registered.id) ?? registered.status,
          updatedAt: registered.updatedAt,
          pendingApprovals: 0,
        },
        dispatched,
      }
      return reply.header('cache-control', 'no-store').code(201).send(response)
    },
  )

  // --------------------------------------------------- lightweight 0-Token filtered event stream

  app.get('/ws/bot-peer', { websocket: true }, (socket) => {
    let authedGrantId: string | undefined
    let unsubscribe: (() => void) | undefined

    const authTimer = setTimeout(() => {
      if (!authedGrantId) socket.close(4401, 'auth_timeout')
    }, 10_000)
    authTimer.unref?.()

    const cleanup = () => {
      clearTimeout(authTimer)
      unsubscribe?.()
      unsubscribe = undefined
    }
    socket.on('close', cleanup)
    socket.on('error', cleanup)

    socket.on('message', (raw: Buffer) => {
      let msg: { type?: unknown; grantToken?: unknown }
      try {
        msg = JSON.parse(raw.toString())
      } catch {
        socket.close(1008, 'invalid_json')
        return
      }
      if (msg.type === 'ping') {
        if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'pong' }))
        return
      }
      if (authedGrantId || msg.type !== 'auth') return
      const grant = grantStore.verifyToken(msg.grantToken)
      if (!grant || !grantStore.hasAction(grant, 'observe')) {
        socket.close(4403, 'invalid_bot_grant')
        return
      }
      clearTimeout(authTimer)
      authedGrantId = grant.grantId

      unsubscribe = botRuntime.subscribe((event) => {
        if (!PEER_EVENT_KINDS.has(event.kind)) return
        const current = grantStore.getGrant(grant.grantId)
        if (!current || (current.expiresAt != null && current.expiresAt <= Date.now())) {
          socket.close(4403, 'grant_revoked')
          return
        }
        const threadId = peerEventThreadId(event)
        if (!threadId || !current.scope.sessions.includes(threadId)) return
        if (socket.readyState === 1) {
          socket.send(JSON.stringify({ type: 'event', runnerId, event }))
        }
      })

      if (socket.readyState === 1) {
        socket.send(
          JSON.stringify({
            type: 'ready',
            runnerId,
            grantId: grant.grantId,
            sessions: grant.scope.sessions,
          }),
        )
      }
    })
  })
}
