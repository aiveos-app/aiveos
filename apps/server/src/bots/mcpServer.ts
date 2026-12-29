import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type {
  BotPeerCreateSessionResponse,
  BotPeerGitDiffResponse,
  BotPeerGitStatusResponse,
  BotPeerInterruptResponse,
  BotPeerModelsResponse,
  BotPeerSendResponse,
  BotPeerSessionDetailResponse,
  BotPeerTranscriptSummary,
  BotSummary,
} from '@aiveos/protocol'
import type { BotStore } from './botStore.js'
import { BOT_MCP_RESOURCES, BOT_MCP_TOOLS } from './mcpToolDefs.js'
import { type BotLiveMirror, paginateBotSessions } from './mirror.js'
import type { BotPeerTransport } from './transport.js'

const MCP_PROTOCOL_VERSION = '2025-03-26'

interface JsonRpcRequest {
  jsonrpc?: unknown
  id?: string | number | null
  method?: unknown
  params?: Record<string, unknown>
}

export interface BotMcpContext {
  botStore: BotStore
  mirror: BotLiveMirror
  transport: BotPeerTransport
}

function rpcOk(id: string | number | null, result: unknown) {
  return { jsonrpc: '2.0', id, result }
}

function rpcErr(id: string | number | null, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function toolResult(payload: unknown, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

function authorizedProjectsForBot(ctx: BotMcpContext, bot: BotSummary) {
  const byRunner = new Map<string, { runnerId: string; runnerName?: string; projects: Set<string>; online?: boolean }>()
  const now = Date.now()
  for (const target of bot.targets) {
    if (!target.actions.includes('create') || !target.scope.projects?.length) continue
    if (target.expiresAt && target.expiresAt <= now) continue
    const existing = byRunner.get(target.targetRunnerId) ?? {
      runnerId: target.targetRunnerId,
      runnerName: ctx.transport.runnerName?.(target.targetRunnerId) ?? target.targetRunnerName,
      projects: new Set<string>(),
      online: ctx.transport.isOnline?.(target.targetRunnerId),
    }
    for (const dir of target.scope.projects) existing.projects.add(dir)
    byRunner.set(target.targetRunnerId, existing)
  }
  return [...byRunner.values()].map((item) => ({
    runnerId: item.runnerId,
    ...(item.runnerName ? { runnerName: item.runnerName } : {}),
    ...(item.online !== undefined ? { online: item.online } : {}),
    projects: [...item.projects],
  }))
}

async function listEnrichedSessions(
  ctx: BotMcpContext,
  bot: BotSummary,
  opts?: { runnerId?: string; status?: string; search?: string; refresh?: boolean },
) {
  const sessions = await ctx.mirror.listSessionsForBot(bot.id, opts)
  return sessions.map((session) => {
    const actions = new Set<string>()
    for (const target of bot.targets) {
      if (target.targetRunnerId !== session.runnerId) continue
      if (target.scope.sessions.includes(session.sessionId)) {
        for (const act of target.actions) actions.add(act)
      }
    }
    return { ...session, allowedActions: [...actions] }
  })
}

export async function executeBotMcpTool(
  ctx: BotMcpContext,
  bot: BotSummary,
  toolName: string,
  args: Record<string, unknown>,
) {
  switch (toolName) {
    case 'list_sessions': {
      const runnerId = typeof args.runnerId === 'string' && args.runnerId ? args.runnerId : undefined
      const status = typeof args.status === 'string' && args.status ? args.status : undefined
      const search = typeof args.search === 'string' && args.search.trim() ? args.search.trim() : undefined
      const limit = typeof args.limit === 'number' ? args.limit : undefined
      const cursor = typeof args.cursor === 'string' && args.cursor.trim() ? args.cursor.trim() : undefined
      const refresh = args.refresh === true
      const enriched = await listEnrichedSessions(ctx, bot, { runnerId, status, search, refresh })
      const page = paginateBotSessions(enriched, { limit, cursor })
      if (!page) return toolResult({ error: 'invalid_cursor' }, true)
      const authorizedProjects = authorizedProjectsForBot(ctx, bot).filter(
        (item) => !runnerId || item.runnerId === runnerId,
      )
      return toolResult({
        bot: { id: bot.id, name: bot.name },
        total: page.total,
        count: page.items.length,
        hasMore: page.hasMore,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        sessions: page.items,
        ...(authorizedProjects.length ? { authorizedProjects } : {}),
      })
    }

    case 'get_session': {
      const runnerId = typeof args.runnerId === 'string' ? args.runnerId : ''
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
      if (!runnerId || !sessionId) return toolResult({ error: 'runnerId and sessionId are required' }, true)
      const target = ctx.botStore.findTargetForSession(bot.id, runnerId, sessionId, 'observe')
      if (!target) return toolResult({ error: 'bot_session_not_authorized', runnerId, sessionId }, true)
      const res = await ctx.transport.request<BotPeerSessionDetailResponse | { error: string }>(
        runnerId,
        '/api/bot-peer/session-detail',
        { grantToken: target.grantToken, sessionId },
      )
      if (res.status !== 200) return toolResult({ status: res.status, ...res.body }, true)
      const runnerName = ctx.transport.runnerName?.(runnerId) ?? target.targetRunnerName
      const detail = res.body as BotPeerSessionDetailResponse
      return toolResult({
        ...detail,
        session: {
          ...detail.session,
          ...(runnerName ? { runnerName } : {}),
          allowedActions: target.actions,
        },
      })
    }

    case 'list_pending_approvals': {
      const runnerId = typeof args.runnerId === 'string' && args.runnerId ? args.runnerId : undefined
      const sessionId = typeof args.sessionId === 'string' && args.sessionId ? args.sessionId : undefined
      const refresh = args.refresh === true
      const approvals = await ctx.mirror.listApprovalsForBot(bot.id, { runnerId, sessionId, refresh })
      return toolResult({ count: approvals.length, approvals })
    }

    case 'list_attention': {
      const items = ctx.mirror.getAttentionItems(bot.id)
      return toolResult({ count: items.length, items })
    }

    case 'read_session': {
      const runnerId = typeof args.runnerId === 'string' ? args.runnerId : ''
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
      if (!runnerId || !sessionId) return toolResult({ error: 'runnerId and sessionId are required' }, true)
      const target = ctx.botStore.findTargetForSession(bot.id, runnerId, sessionId, 'read')
      if (!target) {
        return toolResult(
          {
            error: 'bot_session_read_not_authorized',
            requiredAction: 'read',
            hint: 'Grant the "read" (只读总结) action on this Bot target in the workbench Bots panel to read conversation history.',
            runnerId,
            sessionId,
          },
          true,
        )
      }
      const res = await ctx.transport.request<BotPeerTranscriptSummary | { error: string }>(
        runnerId,
        '/api/bot-peer/transcript',
        {
          grantToken: target.grantToken,
          sessionId,
          ...(typeof args.tailTurns === 'number' ? { tailTurns: args.tailTurns } : {}),
          ...(typeof args.maxChars === 'number' ? { maxChars: args.maxChars } : {}),
          ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}),
        },
      )
      if (res.status !== 200) return toolResult({ status: res.status, ...res.body }, true)
      const runnerName = ctx.transport.runnerName?.(runnerId) ?? target.targetRunnerName
      return toolResult({ ...res.body, ...(runnerName ? { runnerName } : {}) })
    }

    case 'get_session_git_status': {
      const runnerId = typeof args.runnerId === 'string' ? args.runnerId : ''
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
      if (!runnerId || !sessionId) return toolResult({ error: 'runnerId and sessionId are required' }, true)
      const target = ctx.botStore.findTargetForSession(bot.id, runnerId, sessionId, 'read')
      if (!target) {
        return toolResult(
          { error: 'bot_session_read_not_authorized', requiredAction: 'read', runnerId, sessionId },
          true,
        )
      }
      const res = await ctx.transport.request<BotPeerGitStatusResponse | { error: string }>(
        runnerId,
        '/api/bot-peer/git-status',
        { grantToken: target.grantToken, sessionId },
      )
      if (res.status !== 200) return toolResult({ status: res.status, ...res.body }, true)
      const runnerName = ctx.transport.runnerName?.(runnerId) ?? target.targetRunnerName
      return toolResult({ ...res.body, ...(runnerName ? { runnerName } : {}) })
    }

    case 'get_session_git_diff': {
      const runnerId = typeof args.runnerId === 'string' ? args.runnerId : ''
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
      if (!runnerId || !sessionId) return toolResult({ error: 'runnerId and sessionId are required' }, true)
      const target = ctx.botStore.findTargetForSession(bot.id, runnerId, sessionId, 'read')
      if (!target) {
        return toolResult(
          { error: 'bot_session_read_not_authorized', requiredAction: 'read', runnerId, sessionId },
          true,
        )
      }
      const res = await ctx.transport.request<BotPeerGitDiffResponse | { error: string }>(
        runnerId,
        '/api/bot-peer/git-diff',
        {
          grantToken: target.grantToken,
          sessionId,
          ...(typeof args.path === 'string' && args.path.trim() ? { path: args.path.trim() } : {}),
          ...(args.staged === true ? { staged: true } : {}),
          ...(typeof args.maxChars === 'number' ? { maxChars: args.maxChars } : {}),
        },
      )
      if (res.status !== 200) return toolResult({ status: res.status, ...res.body }, true)
      const runnerName = ctx.transport.runnerName?.(runnerId) ?? target.targetRunnerName
      return toolResult({ ...res.body, ...(runnerName ? { runnerName } : {}) })
    }

    case 'send_message': {
      const runnerId = typeof args.runnerId === 'string' ? args.runnerId : ''
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
      const text = typeof args.text === 'string' ? args.text.trim() : ''
      if (!runnerId || !sessionId || !text) {
        return toolResult({ error: 'runnerId, sessionId, and text are required' }, true)
      }
      const target = ctx.botStore.findTargetForSession(bot.id, runnerId, sessionId, 'send')
      if (!target) return toolResult({ error: 'bot_session_send_not_authorized', runnerId, sessionId }, true)
      const idempotencyKey =
        typeof args.idempotencyKey === 'string' && args.idempotencyKey.trim()
          ? args.idempotencyKey.trim()
          : crypto.randomUUID()
      const mode = args.mode === 'queue' ? 'queue' : args.mode === 'steer' ? 'steer' : 'if_idle'
      const res = await ctx.transport.request<BotPeerSendResponse | { error: string }>(runnerId, '/api/bot-peer/send', {
        grantToken: target.grantToken,
        sessionId,
        text,
        mode,
        idempotencyKey,
        ...(typeof args.provider === 'string' && args.provider ? { provider: args.provider } : {}),
        ...(typeof args.model === 'string' && args.model ? { model: args.model } : {}),
        ...(typeof args.effort === 'string' && args.effort ? { effort: args.effort } : {}),
      })
      if (res.status !== 200) return toolResult({ status: res.status, ...res.body }, true)
      return toolResult(res.body)
    }

    case 'interrupt_session': {
      const runnerId = typeof args.runnerId === 'string' ? args.runnerId : ''
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
      if (!runnerId || !sessionId) return toolResult({ error: 'runnerId and sessionId are required' }, true)
      const target = ctx.botStore.findTargetForSession(bot.id, runnerId, sessionId, 'send')
      if (!target) return toolResult({ error: 'bot_session_send_not_authorized', runnerId, sessionId }, true)
      const res = await ctx.transport.request<BotPeerInterruptResponse | { error: string }>(
        runnerId,
        '/api/bot-peer/interrupt',
        { grantToken: target.grantToken, sessionId },
      )
      if (res.status !== 200) return toolResult({ status: res.status, ...res.body }, true)
      return toolResult(res.body)
    }

    case 'list_models': {
      const runnerId = typeof args.runnerId === 'string' ? args.runnerId.trim() : ''
      if (!runnerId) return toolResult({ error: 'runnerId is required' }, true)
      const now = Date.now()
      const target = ctx.botStore
        .listStoredTargets(bot.id)
        .find((t) => t.targetRunnerId === runnerId && (!t.expiresAt || t.expiresAt > now))
      if (!target) return toolResult({ error: 'bot_runner_not_authorized', runnerId }, true)
      const res = await ctx.transport.request<BotPeerModelsResponse | { error: string }>(
        runnerId,
        '/api/bot-peer/models',
        {
          grantToken: target.grantToken,
          ...(typeof args.provider === 'string' && args.provider.trim() ? { provider: args.provider.trim() } : {}),
          ...(args.refresh === true ? { refresh: true } : {}),
        },
      )
      if (res.status !== 200) return toolResult({ status: res.status, ...res.body }, true)
      const runnerName = ctx.transport.runnerName?.(runnerId) ?? target.targetRunnerName
      return toolResult({ ...res.body, ...(runnerName ? { runnerName } : {}) })
    }

    case 'create_session': {
      const runnerId = typeof args.runnerId === 'string' ? args.runnerId : ''
      const cwd = typeof args.cwd === 'string' ? args.cwd.trim() : ''
      if (!runnerId || !cwd) return toolResult({ error: 'runnerId and cwd are required' }, true)
      const target = ctx.botStore.findTargetForProject(bot.id, runnerId, 'create', cwd)
      if (!target) {
        return toolResult(
          {
            error: 'bot_project_create_not_authorized',
            hint: 'Enable "允许在授权项目目录新建会话" and authorize this project directory in Bot settings.',
            runnerId,
            cwd,
            authorizedProjects: authorizedProjectsForBot(ctx, bot),
          },
          true,
        )
      }
      const res = await ctx.transport.request<BotPeerCreateSessionResponse | { error: string }>(
        runnerId,
        '/api/bot-peer/create-session',
        {
          grantToken: target.grantToken,
          cwd,
          ...(typeof args.provider === 'string' && args.provider ? { provider: args.provider } : {}),
          ...(typeof args.model === 'string' && args.model ? { model: args.model } : {}),
          ...(typeof args.effort === 'string' && args.effort ? { effort: args.effort } : {}),
          ...(typeof args.initialPrompt === 'string' && args.initialPrompt
            ? { initialPrompt: args.initialPrompt }
            : {}),
        },
      )
      if (res.status !== 201 && res.status !== 200) return toolResult({ status: res.status, ...res.body }, true)
      const created = res.body as BotPeerCreateSessionResponse
      if (created?.session?.sessionId) {
        ctx.botStore.addSessionToTarget(target.grantId, created.session.sessionId)
        void ctx.mirror.refreshTarget(target.grantId)
      }
      return toolResult(created)
    }

    default:
      return toolResult({ error: `unknown_tool: ${toolName}` }, true)
  }
}

async function readBotMcpResource(ctx: BotMcpContext, bot: BotSummary, uri: string) {
  if (uri === 'aiveos://bot/sessions') {
    const sessions = await listEnrichedSessions(ctx, bot)
    return {
      contents: [
        { uri, mimeType: 'application/json', text: JSON.stringify({ count: sessions.length, sessions }, null, 2) },
      ],
    }
  }
  if (uri === 'aiveos://bot/attention') {
    const items = ctx.mirror.getAttentionItems(bot.id)
    return {
      contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ count: items.length, items }, null, 2) }],
    }
  }
  if (uri === 'aiveos://bot/projects') {
    const projects = authorizedProjectsForBot(ctx, bot)
    return {
      contents: [{ uri, mimeType: 'application/json', text: JSON.stringify({ projects }, null, 2) }],
    }
  }
  return null
}

export async function handleBotMcpRpc(
  ctx: BotMcpContext,
  bot: BotSummary,
  payload: JsonRpcRequest,
): Promise<{ status: number; body?: unknown }> {
  if (!payload || typeof payload !== 'object' || payload.jsonrpc !== '2.0' || typeof payload.method !== 'string') {
    return { status: 400, body: rpcErr(null, -32600, 'Invalid JSON-RPC request') }
  }
  const id = payload.id ?? null
  const isNotification = payload.id === undefined

  switch (payload.method) {
    case 'initialize': {
      const clientVersion =
        typeof payload.params?.protocolVersion === 'string' ? payload.params.protocolVersion : MCP_PROTOCOL_VERSION
      return {
        status: 200,
        body: rpcOk(id, {
          protocolVersion: clientVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: { name: 'aiveos-bot-mcp', version: '1.1.0' },
          instructions:
            'You are a read-only AiveOS cross-session coordinator Bot. NEVER directly modify project files or run local fixes outside MCP; always delegate code edits, repo debugging, and command execution to authorized sessions via send_message (or create_session on authorizedProjects). Call list_models(runnerId) before specifying provider/model/effort in create_session or send_message. Use list_sessions / get_session / list_attention to inspect status, read_session / get_session_git_status / get_session_git_diff to review work, and interrupt_session if a dispatched turn goes off-track.',
        }),
      }
    }
    case 'notifications/initialized':
      return { status: 202 }
    case 'ping':
      return isNotification ? { status: 202 } : { status: 200, body: rpcOk(id, {}) }
    case 'tools/list':
      return { status: 200, body: rpcOk(id, { tools: BOT_MCP_TOOLS }) }
    case 'tools/call': {
      const name = typeof payload.params?.name === 'string' ? payload.params.name : ''
      const args =
        payload.params?.arguments &&
        typeof payload.params.arguments === 'object' &&
        !Array.isArray(payload.params.arguments)
          ? (payload.params.arguments as Record<string, unknown>)
          : {}
      if (!name) return { status: 200, body: rpcErr(id, -32602, 'Missing tool name') }
      const result = await executeBotMcpTool(ctx, bot, name, args)
      return { status: 200, body: rpcOk(id, result) }
    }
    case 'resources/list':
      return { status: 200, body: rpcOk(id, { resources: BOT_MCP_RESOURCES }) }
    case 'resources/read': {
      const uri = typeof payload.params?.uri === 'string' ? payload.params.uri : ''
      const content = uri ? await readBotMcpResource(ctx, bot, uri) : null
      if (!content) return { status: 200, body: rpcErr(id, -32002, `Resource not found: ${uri}`) }
      return { status: 200, body: rpcOk(id, content) }
    }
    default:
      return isNotification
        ? { status: 202 }
        : { status: 200, body: rpcErr(id, -32601, `Method not found: ${payload.method}`) }
  }
}

export function registerBotMcpRoutes(app: FastifyInstance, ctx: BotMcpContext, path = '/api/bot-mcp'): void {
  const verifyBot = (authHeader: string | undefined) => {
    if (!authHeader?.startsWith('Bearer ')) return undefined
    return ctx.botStore.verifyMcpToken(authHeader.slice(7).trim())
  }

  app.post(path, { bodyLimit: 256 * 1024 }, async (req, reply) => {
    const bot = verifyBot(req.headers.authorization)
    if (!bot) return reply.header('cache-control', 'no-store').code(401).send({ error: 'invalid_bot_mcp_token' })
    const body = req.body
    reply.header('cache-control', 'no-store').header('mcp-protocol-version', MCP_PROTOCOL_VERSION)
    if (Array.isArray(body)) {
      const responses: unknown[] = []
      for (const item of body) {
        const res = await handleBotMcpRpc(ctx, bot, item as JsonRpcRequest)
        if (res.body !== undefined) responses.push(res.body)
      }
      return responses.length ? reply.code(200).send(responses) : reply.code(202).send()
    }
    const res = await handleBotMcpRpc(ctx, bot, body as JsonRpcRequest)
    return res.body === undefined ? reply.code(res.status).send() : reply.code(res.status).send(res.body)
  })

  app.get(path, (req, reply) => {
    const bot = verifyBot(req.headers.authorization)
    if (!bot) return reply.header('cache-control', 'no-store').code(401).send({ error: 'invalid_bot_mcp_token' })
    return reply.header('cache-control', 'no-store').code(405).send({ error: 'use_post_streamable_http' })
  })

  app.delete(path, (req, reply) => {
    const bot = verifyBot(req.headers.authorization)
    if (!bot) return reply.header('cache-control', 'no-store').code(401).send({ error: 'invalid_bot_mcp_token' })
    return reply.header('cache-control', 'no-store').code(204).send()
  })
}
