import type { FastifyReply } from 'fastify'
import type {
  AgentEvent,
  AgentItem,
  ApprovalPolicy,
  BotGrantSummary,
  BotPeerTranscriptItem,
  BotPeerTranscriptSummary,
  BotPeerTranscriptTurn,
  SandboxMode,
  SessionStatus,
  SessionSummary,
  Transcript,
} from '@aiveos/protocol'
import type { Config } from '../config.js'
import type { ConversationService } from '../conversations/service.js'
import { registry } from '../providers/registry.js'
import type { SessionMcpServer } from '../providers/types.js'
import type { BotGrantStore } from './grantStore.js'
import type { BotPeerRuntime } from './peerRuntime.js'
import { ensureBotWorkspace, isBotWorkspacePath } from './workspace.js'

export const DEFAULT_HUMAN_GUARD_MS = 60_000
export const DEFAULT_TAIL_TURNS = 3
export const MAX_TAIL_TURNS = 20
export const DEFAULT_MAX_CHARS = 12_000
export const MAX_CHARS = 40_000
export const MAX_SEND_TEXT = 32_000
export const VALID_SANDBOXES = new Set<SandboxMode>(['read-only', 'workspace-write', 'danger-full-access'])
export const VALID_POLICIES = new Set<ApprovalPolicy>([
  'untrusted',
  'on-request',
  'never',
  'auto',
  'accept-edits',
  'plan',
])
export const SANDBOX_RANK: Record<SandboxMode, number> = {
  'read-only': 0,
  'workspace-write': 1,
  'danger-full-access': 2,
}
export const APPROVAL_RANK: Record<ApprovalPolicy, number> = {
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

export function peerEventThreadId(event: AgentEvent): string | undefined {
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

export async function listAllLocalSessions(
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

export async function resolveSessionSummary(
  sessionId: string,
  conversations?: ConversationService,
): Promise<SessionSummary | undefined> {
  const managed = conversations?.get(sessionId)
  if (managed && !managed.deleted) return managed.summary
  const provider = await registry.forSession(sessionId)
  if (!provider) return undefined
  return (await provider.getSession(sessionId).catch(() => null)) ?? undefined
}

export function sendBotPeerError(reply: FastifyReply, status: number, error: string) {
  return reply.header('cache-control', 'no-store').code(status).send({ error })
}

export function readGrantFromBody(
  grantStore: BotGrantStore,
  body: unknown,
  reply: FastifyReply,
): BotGrantSummary | undefined {
  const token = (body as { grantToken?: unknown } | undefined)?.grantToken
  const grant = grantStore.verifyToken(token)
  if (!grant) {
    sendBotPeerError(reply, 401, 'invalid_bot_grant')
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
  options: { runnerId: string; grantStore: BotGrantStore; conversations?: ConversationService },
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
  options: { botRuntime: BotPeerRuntime; conversations?: ConversationService },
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
