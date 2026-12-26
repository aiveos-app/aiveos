import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type {
  BotPeerCreateSessionResponse,
  BotPeerSendResponse,
  BotPeerTranscriptSummary,
  BotSummary,
} from '@aiveos/protocol'
import type { BotStore } from './botStore.js'
import type { BotLiveMirror } from './mirror.js'
import type { BotPeerTransport } from './transport.js'

const MCP_PROTOCOL_VERSION = '2025-03-26'

interface JsonRpcRequest {
  jsonrpc?: unknown
  id?: string | number | null
  method?: unknown
  params?: Record<string, unknown>
}

interface McpToolAnnotations {
  readOnlyHint: boolean
  destructiveHint: boolean
  idempotentHint: boolean
  openWorldHint: boolean
}

interface McpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: McpToolAnnotations
}

const READ_ONLY_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}

const WRITE_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
}

const BOT_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'list_sessions',
    description:
      'List authorized AiveOS sessions across connected Runners with real-time status (idle, working, waitingApproval, waitingInput, error, unconfirmed) and allowedActions (observe, read, send, create). Only call read_session when "read" is in allowedActions, and send_message when "send" is in allowedActions.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        runnerId: { type: 'string', description: 'Optional Runner ID filter.' },
        status: {
          type: 'string',
          description: 'Optional status filter: idle | working | waitingApproval | waitingInput | error | unconfirmed.',
        },
        refresh: { type: 'boolean', description: 'Force a live refresh from target Runners before returning.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_session',
    description:
      'Read the tail turns of an authorized session transcript (compacted to stay within token budget). Use this on demand when summarizing or diagnosing.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      required: ['runnerId', 'sessionId'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID.' },
        sessionId: { type: 'string', description: 'Target session ID.' },
        tailTurns: { type: 'integer', minimum: 1, maximum: 20, description: 'Number of recent turns (default 3).' },
        maxChars: {
          type: 'integer',
          minimum: 500,
          maximum: 40000,
          description: 'Maximum text character budget (default 12000).',
        },
        cursor: { type: 'string', description: 'Optional pagination cursor for older turns.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_pending_approvals',
    description: 'List pending approval or user-input requests across authorized sessions.',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        runnerId: { type: 'string', description: 'Optional Runner ID filter.' },
        sessionId: { type: 'string', description: 'Optional session ID filter.' },
        refresh: { type: 'boolean', description: 'Force a live refresh from target Runners.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'send_message',
    description:
      'Send a follow-up message to an authorized session. Respects anti-collision guards: refuses if the session is waiting for human approval/input or if the human recently interacted (when mode=if_idle).',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      required: ['runnerId', 'sessionId', 'text'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID.' },
        sessionId: { type: 'string', description: 'Target session ID.' },
        text: { type: 'string', description: 'Message text to send.' },
        mode: {
          type: 'string',
          enum: ['if_idle', 'queue'],
          description:
            'if_idle (default) yields if human was recently active; queue enqueues into the conversation queue.',
        },
        idempotencyKey: {
          type: 'string',
          description: 'Optional idempotency key to prevent duplicate delivery on retry.',
        },
        provider: { type: 'string', description: 'Optional provider override if supported.' },
        model: { type: 'string', description: 'Optional model override.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_session',
    description: 'Create a new session in an explicitly authorized project directory on a target Runner.',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      required: ['runnerId', 'cwd'],
      properties: {
        runnerId: { type: 'string', description: 'Target Runner ID.' },
        cwd: { type: 'string', description: 'Authorized project directory path on the target Runner.' },
        provider: { type: 'string', description: 'Optional provider id (codex, claude, opencode, antigravity).' },
        model: { type: 'string', description: 'Optional model id.' },
        initialPrompt: { type: 'string', description: 'Optional first prompt to dispatch immediately.' },
      },
      additionalProperties: false,
    },
  },
]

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
      const refresh = args.refresh === true
      const sessions = await ctx.mirror.listSessionsForBot(bot.id, { runnerId, status, refresh })
      const enriched = sessions.map((session) => {
        const actions = new Set<string>()
        for (const target of bot.targets) {
          if (target.targetRunnerId !== session.runnerId) continue
          if (target.scope.sessions.includes(session.sessionId)) {
            for (const act of target.actions) actions.add(act)
          }
        }
        return { ...session, allowedActions: [...actions] }
      })
      return toolResult({ bot: { id: bot.id, name: bot.name }, count: enriched.length, sessions: enriched })
    }

    case 'list_pending_approvals': {
      const runnerId = typeof args.runnerId === 'string' && args.runnerId ? args.runnerId : undefined
      const sessionId = typeof args.sessionId === 'string' && args.sessionId ? args.sessionId : undefined
      const refresh = args.refresh === true
      const approvals = await ctx.mirror.listApprovalsForBot(bot.id, { runnerId, sessionId, refresh })
      return toolResult({ count: approvals.length, approvals })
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
            hint: 'Grant the "read" (读对话) action on this Bot target in the workbench Bots panel to read conversation history.',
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
      const res = await ctx.transport.request<BotPeerSendResponse | { error: string }>(runnerId, '/api/bot-peer/send', {
        grantToken: target.grantToken,
        sessionId,
        text,
        mode: args.mode === 'queue' ? 'queue' : 'if_idle',
        idempotencyKey,
        ...(typeof args.provider === 'string' && args.provider ? { provider: args.provider } : {}),
        ...(typeof args.model === 'string' && args.model ? { model: args.model } : {}),
      })
      if (res.status !== 200) return toolResult({ status: res.status, ...res.body }, true)
      return toolResult(res.body)
    }

    case 'create_session': {
      const runnerId = typeof args.runnerId === 'string' ? args.runnerId : ''
      const cwd = typeof args.cwd === 'string' ? args.cwd.trim() : ''
      if (!runnerId || !cwd) return toolResult({ error: 'runnerId and cwd are required' }, true)
      const target = ctx.botStore.findTargetForProject(bot.id, runnerId, 'create')
      if (!target) return toolResult({ error: 'bot_project_create_not_authorized', runnerId, cwd }, true)
      const res = await ctx.transport.request<BotPeerCreateSessionResponse | { error: string }>(
        runnerId,
        '/api/bot-peer/create-session',
        {
          grantToken: target.grantToken,
          cwd,
          ...(typeof args.provider === 'string' && args.provider ? { provider: args.provider } : {}),
          ...(typeof args.model === 'string' && args.model ? { model: args.model } : {}),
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
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'aiveos-bot-mcp', version: '1.0.0' },
          instructions:
            'You are a read-only AiveOS cross-session coordinator Bot. NEVER directly modify project files or run local fixes outside MCP; always delegate code edits, repo debugging, and command execution to authorized sessions via send_message (or create_session when authorized). Check allowedActions from list_sessions first; if a session lacks read/send permission or is outside scope, explain what permission is needed instead of editing files locally.',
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
