import type { FastifyInstance } from 'fastify'
import type {
  BotPeerApprovalItem,
  BotPeerGitDiffResponse,
  BotPeerGitStatusResponse,
  BotPeerModelsResponse,
  BotPeerProviderModels,
  BotPeerSessionDetailResponse,
  BotPeerSessionItem,
  Transcript,
} from '@aiveos/protocol'
import type { Config } from '../config.js'
import type { ConversationService } from '../conversations/service.js'
import { gitFileDiff, gitStatus } from '../files/git.js'
import { workspaceAccessRoots, WorkspaceError } from '../files/workspace.js'
import { readProviderModels } from '../providers/modelCache.js'
import { probeCache } from '../providers/probeCache.js'
import { registry } from '../providers/registry.js'
import type { BotGrantStore } from './grantStore.js'
import type { BotPeerRuntime } from './peerRuntime.js'
import {
  compactTranscriptForBot,
  DEFAULT_MAX_CHARS,
  MAX_CHARS,
  readGrantFromBody,
  resolveSessionSummary,
  sendBotPeerError,
} from './peerTranscript.js'

export interface BotPeerInspectOptions {
  runnerId: string
  grantStore: BotGrantStore
  botRuntime: BotPeerRuntime
  conversations?: ConversationService
}

export function registerBotPeerInspectRoutes(
  app: FastifyInstance,
  config: Config,
  options: BotPeerInspectOptions,
): void {
  const { runnerId, grantStore, botRuntime, conversations } = options

  app.post<{ Body: { grantToken?: string; sessionId?: string } }>(
    '/api/bot-peer/session-detail',
    { bodyLimit: 64 * 1024 },
    async (req, reply) => {
      const grant = readGrantFromBody(grantStore, req.body, reply)
      if (!grant) return
      const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : ''
      if (!sessionId) return sendBotPeerError(reply, 400, 'session_id_required')
      if (!grantStore.allowsSession(grant, sessionId, 'observe')) {
        return sendBotPeerError(reply, 403, 'bot_session_forbidden')
      }

      const summary = await resolveSessionSummary(sessionId, conversations)
      if (!summary) return sendBotPeerError(reply, 404, 'session_not_found')

      const approvals: BotPeerApprovalItem[] = botRuntime.pendingApprovalsForSession(sessionId).map((item) => ({
        runnerId,
        requestId: item.requestId,
        threadId: item.threadId,
        title: item.title,
        type: item.type,
        ...(item.detail ? { detail: item.detail } : {}),
        ...(item.reason !== undefined ? { reason: item.reason } : {}),
        ...(item.questions ? { questions: item.questions } : {}),
      }))
      const lastHumanAt = botRuntime.lastHumanActivity(sessionId)
      const session: BotPeerSessionItem = {
        runnerId,
        sessionId: summary.id,
        title: summary.title,
        provider: summary.provider,
        cwd: summary.cwd,
        status: botRuntime.liveStatus(sessionId) ?? summary.status,
        updatedAt: summary.updatedAt,
        pendingApprovals: approvals.length,
        ...(lastHumanAt ? { lastHumanAt } : {}),
        ...(summary.preview ? { preview: summary.preview } : {}),
      }

      let lastTurn: BotPeerSessionDetailResponse['lastTurn']
      if (grantStore.allowsSession(grant, sessionId, 'read')) {
        let transcript: Transcript | null = null
        if (conversations?.get(sessionId)) {
          transcript = await conversations.transcript(sessionId, { limit: 1 }).catch(() => null)
        } else {
          const provider = await registry.forSession(sessionId).catch(() => null)
          if (provider) transcript = await provider.getTranscript(sessionId, { limit: 1 }).catch(() => null)
        }
        if (transcript) {
          const compact = compactTranscriptForBot(runnerId, transcript, 1, 4_000)
          lastTurn = compact.turns.at(-1)
        }
      }

      const res: BotPeerSessionDetailResponse = {
        session,
        pendingApprovals: approvals,
        ...(lastTurn ? { lastTurn } : {}),
      }
      return reply.header('cache-control', 'no-store').send(res)
    },
  )

  app.post<{ Body: { grantToken?: string; sessionId?: string } }>(
    '/api/bot-peer/git-status',
    { bodyLimit: 64 * 1024 },
    async (req, reply) => {
      const grant = readGrantFromBody(grantStore, req.body, reply)
      if (!grant) return
      const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : ''
      if (!sessionId) return sendBotPeerError(reply, 400, 'session_id_required')
      if (!grantStore.allowsSession(grant, sessionId, 'read')) {
        return sendBotPeerError(reply, 403, 'bot_session_forbidden')
      }
      const summary = await resolveSessionSummary(sessionId, conversations)
      if (!summary) return sendBotPeerError(reply, 404, 'session_not_found')

      try {
        const roots = workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess)
        const status = await gitStatus(roots, summary.cwd)
        let stagedCount = 0
        let unstagedCount = 0
        let untrackedCount = 0
        const files = status.files.slice(0, 120).map((f) => {
          if (f.staged) stagedCount++
          if (f.unstaged) unstagedCount++
          if (f.untracked) untrackedCount++
          const code = f.untracked ? '??' : `${f.index}${f.working}`.trim() || 'M'
          return { path: f.path, status: code, staged: f.staged, unstaged: f.unstaged }
        })
        grantStore.recordAudit(grant.grantId, grant.botId, 'peer.git_status', sessionId)
        const res: BotPeerGitStatusResponse = {
          runnerId,
          sessionId,
          cwd: summary.cwd,
          isRepo: status.isRepo,
          repoRoot: status.repoRoot,
          branch: status.branch,
          upstream: status.upstream,
          ahead: status.ahead,
          behind: status.behind,
          dirty: status.files.length > 0,
          stagedCount,
          unstagedCount,
          untrackedCount,
          files,
        }
        return reply.header('cache-control', 'no-store').send(res)
      } catch (err) {
        if (err instanceof WorkspaceError) return sendBotPeerError(reply, err.status, err.message)
        throw err
      }
    },
  )

  app.post<{ Body: { grantToken?: string; sessionId?: string; path?: string; staged?: boolean; maxChars?: number } }>(
    '/api/bot-peer/git-diff',
    { bodyLimit: 64 * 1024 },
    async (req, reply) => {
      const grant = readGrantFromBody(grantStore, req.body, reply)
      if (!grant) return
      const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : ''
      if (!sessionId) return sendBotPeerError(reply, 400, 'session_id_required')
      if (!grantStore.allowsSession(grant, sessionId, 'read')) {
        return sendBotPeerError(reply, 403, 'bot_session_forbidden')
      }
      const summary = await resolveSessionSummary(sessionId, conversations)
      if (!summary) return sendBotPeerError(reply, 404, 'session_not_found')

      const filePath = typeof req.body?.path === 'string' && req.body.path.trim() ? req.body.path.trim() : undefined
      const staged = req.body?.staged === true
      const rawMax = typeof req.body?.maxChars === 'number' ? req.body.maxChars : DEFAULT_MAX_CHARS
      const maxChars = Math.max(500, Math.min(Math.floor(rawMax), MAX_CHARS))

      try {
        const roots = workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess)
        const rawDiff = await gitFileDiff(roots, summary.cwd, {
          ...(filePath ? { path: filePath } : {}),
          staged,
          includeUntracked: !staged,
        })
        const truncated = rawDiff.length > maxChars
        const diff = truncated ? `${rawDiff.slice(0, Math.max(0, maxChars - 16))}…[truncated]` : rawDiff
        grantStore.recordAudit(grant.grantId, grant.botId, 'peer.git_diff', sessionId, {
          ...(filePath ? { path: filePath } : {}),
          staged,
        })
        const res: BotPeerGitDiffResponse = {
          runnerId,
          sessionId,
          cwd: summary.cwd,
          ...(filePath ? { path: filePath } : {}),
          staged,
          ...(truncated ? { truncated: true } : {}),
          diff,
        }
        return reply.header('cache-control', 'no-store').send(res)
      } catch (err) {
        if (err instanceof WorkspaceError) return sendBotPeerError(reply, err.status, err.message)
        throw err
      }
    },
  )

  app.post<{ Body: { grantToken?: string; provider?: string; refresh?: boolean } }>(
    '/api/bot-peer/models',
    { bodyLimit: 64 * 1024 },
    async (req, reply) => {
      const grant = readGrantFromBody(grantStore, req.body, reply)
      if (!grant) return
      if (
        !grantStore.hasAction(grant, 'observe') &&
        !grantStore.hasAction(grant, 'create') &&
        !grantStore.hasAction(grant, 'send')
      ) {
        return sendBotPeerError(reply, 403, 'bot_action_forbidden')
      }
      const filterProvider =
        typeof req.body?.provider === 'string' && req.body.provider.trim() ? req.body.provider.trim() : undefined
      const refresh = req.body?.refresh === true
      const targets = filterProvider ? registry.list().filter((p) => p.id === filterProvider) : registry.list()
      const defaultProviderId = registry.default?.id ?? null

      const providers: BotPeerProviderModels[] = await Promise.all(
        targets.map(async (provider) => {
          const status = await probeCache.probe(provider).catch(() => ({
            id: provider.id,
            displayName: provider.displayName,
            available: false,
            authenticated: false,
          }))
          const modelsRes = status.available
            ? await readProviderModels(provider, undefined, refresh).catch(() => ({ data: [] }))
            : { data: [] }
          return {
            id: provider.id,
            displayName: status.displayName || provider.displayName,
            available: Boolean(status.available),
            ...(status.authenticated !== undefined ? { authenticated: status.authenticated } : {}),
            ...(provider.id === defaultProviderId ? { isDefault: true } : {}),
            models: modelsRes.data.map((m) => ({
              id: m.id,
              displayName: m.displayName || m.id,
              ...(m.defaultEffort ? { defaultEffort: m.defaultEffort } : {}),
              ...(m.efforts?.length ? { efforts: m.efforts } : {}),
              ...(typeof m.contextWindow === 'number' ? { contextWindow: m.contextWindow } : {}),
            })),
          }
        }),
      )

      const res: BotPeerModelsResponse = {
        runnerId,
        defaultProvider: defaultProviderId,
        providers,
      }
      return reply.header('cache-control', 'no-store').send(res)
    },
  )
}
