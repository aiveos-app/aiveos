import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type {
  ApprovalPolicy,
  BotPeerCreateSessionRequest,
  BotPeerCreateSessionResponse,
  BotPeerInterruptRequest,
  BotPeerInterruptResponse,
  BotPeerSendRequest,
  BotPeerSendResponse,
  SandboxMode,
} from '@aiveos/protocol'
import type { Config } from '../config.js'
import type { ConversationService } from '../conversations/service.js'
import { resolveDirectory, workspaceAccessRoots, WorkspaceError } from '../files/workspace.js'
import type { FirstTurnLessons } from '../memory/lessons.js'
import { registry } from '../providers/registry.js'
import type { BotGrantStore } from './grantStore.js'
import type { BotPeerRuntime } from './peerRuntime.js'
import {
  APPROVAL_RANK,
  MAX_SEND_TEXT,
  PEER_EVENT_KINDS,
  peerEventThreadId,
  readGrantFromBody,
  resolveSessionSummary,
  SANDBOX_RANK,
  sendBotPeerError,
  VALID_POLICIES,
  VALID_SANDBOXES,
} from './peerTranscript.js'

export interface BotPeerActionOptions {
  runnerId: string
  grantStore: BotGrantStore
  botRuntime: BotPeerRuntime
  conversations?: ConversationService
  lessonRecall?: FirstTurnLessons
  humanActiveGuardMs: number
}

async function resolveActiveTurnId(
  sessionId: string,
  botRuntime: BotPeerRuntime,
  conversations?: ConversationService,
): Promise<string | undefined> {
  const live = botRuntime.activeTurnId(sessionId)
  if (live) return live
  const transcript = conversations?.get(sessionId)
    ? await conversations.transcript(sessionId, { limit: 1 }).catch(() => null)
    : await registry
        .forSession(sessionId)
        .then((p) => p?.getTranscript(sessionId, { limit: 1 }) ?? null)
        .catch(() => null)
  const latest = transcript?.turns.at(-1)
  return latest?.status === 'inProgress' ? latest.id : undefined
}

export function registerBotPeerActionRoutes(app: FastifyInstance, config: Config, options: BotPeerActionOptions): void {
  const { runnerId, grantStore, botRuntime, conversations, lessonRecall, humanActiveGuardMs } = options

  app.post<{ Body: Partial<BotPeerSendRequest> }>(
    '/api/bot-peer/send',
    { bodyLimit: 128 * 1024 },
    async (req, reply) => {
      const grant = readGrantFromBody(grantStore, req.body, reply)
      if (!grant) return
      const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : ''
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : ''
      const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : ''
      const mode = req.body?.mode === 'queue' ? 'queue' : req.body?.mode === 'steer' ? 'steer' : 'if_idle'
      if (!sessionId || !text || text.length > MAX_SEND_TEXT || !idempotencyKey || idempotencyKey.length > 128) {
        return sendBotPeerError(reply, 400, 'invalid_bot_send_request')
      }
      if (!grantStore.allowsSession(grant, sessionId, 'send')) {
        return sendBotPeerError(reply, 403, 'bot_session_forbidden')
      }

      const summary = await resolveSessionSummary(sessionId, conversations)
      if (!summary) return sendBotPeerError(reply, 404, 'session_not_found')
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
      const effort = typeof req.body?.effort === 'string' && req.body.effort.trim() ? req.body.effort.trim() : undefined
      const input = [{ type: 'text' as const, text }]

      // 3. Optional mid-turn interjection (`mode=steer`) when a turn is actively running.
      if (mode === 'steer' && liveStatus === 'working') {
        const activeTurnId = await resolveActiveTurnId(sessionId, botRuntime, conversations)
        if (activeTurnId) {
          let steered = false
          if (conversations?.get(sessionId)) {
            try {
              const route = conversations.nativeRoute(sessionId, activeTurnId)
              await route.provider.steer(route.threadId, route.turnId, input)
              steered = true
            } catch {
              steered = false
            }
          } else {
            const steerProvider = registry.get(targetProviderId) ?? (await registry.forSession(sessionId))
            if (steerProvider) {
              try {
                await steerProvider.steer(sessionId, activeTurnId, input)
                steered = true
              } catch {
                steered = false
              }
            }
          }
          if (steered) {
            grantStore.recordAudit(grant.grantId, grant.botId, 'peer.steer_message', sessionId, {
              turnId: activeTurnId,
              textPreview: text.slice(0, 120),
            })
            const response: BotPeerSendResponse = {
              ok: true,
              dispatched: true,
              steered: true,
              operationId: activeTurnId,
              sessionId,
            }
            return reply.header('cache-control', 'no-store').send(response)
          }
        }
      }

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
            ...(effort ? { effort } : {}),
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
      if (!provider) return sendBotPeerError(reply, 503, 'provider_unavailable')
      const opts = {
        ...(typeof req.body?.model === 'string' && req.body.model ? { model: req.body.model } : {}),
        ...(effort ? { effort } : {}),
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

  app.post<{ Body: Partial<BotPeerInterruptRequest> }>(
    '/api/bot-peer/interrupt',
    { bodyLimit: 64 * 1024 },
    async (req, reply) => {
      const grant = readGrantFromBody(grantStore, req.body, reply)
      if (!grant) return
      const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : ''
      if (!sessionId) return sendBotPeerError(reply, 400, 'session_id_required')
      if (!grantStore.allowsSession(grant, sessionId, 'send')) {
        return sendBotPeerError(reply, 403, 'bot_session_forbidden')
      }
      const summary = await resolveSessionSummary(sessionId, conversations)
      if (!summary) return sendBotPeerError(reply, 404, 'session_not_found')

      const activeTurnId = await resolveActiveTurnId(sessionId, botRuntime, conversations)
      let interrupted = false
      if (activeTurnId) {
        if (conversations?.get(sessionId)) {
          try {
            const route = conversations.nativeRoute(sessionId, activeTurnId)
            await route.provider.interrupt(route.threadId, route.turnId)
            interrupted = true
          } catch {
            interrupted = false
          }
        } else {
          const provider = await registry.forSession(sessionId)
          if (provider) {
            try {
              await provider.interrupt(sessionId, activeTurnId)
              interrupted = true
            } catch {
              interrupted = false
            }
          }
        }
      }
      grantStore.recordAudit(grant.grantId, grant.botId, 'peer.interrupt_session', sessionId, {
        interrupted,
        ...(activeTurnId ? { turnId: activeTurnId } : {}),
      })
      const res: BotPeerInterruptResponse = {
        ok: true,
        interrupted,
        sessionId,
        status: botRuntime.liveStatus(sessionId) ?? summary.status,
      }
      return reply.header('cache-control', 'no-store').send(res)
    },
  )

  app.post<{ Body: Partial<BotPeerCreateSessionRequest> }>(
    '/api/bot-peer/create-session',
    { bodyLimit: 128 * 1024 },
    async (req, reply) => {
      const grant = readGrantFromBody(grantStore, req.body, reply)
      if (!grant) return
      const rawCwd = typeof req.body?.cwd === 'string' ? req.body.cwd.trim() : ''
      if (!rawCwd) return sendBotPeerError(reply, 400, 'cwd_required')

      let resolvedCwd: string
      try {
        resolvedCwd = await resolveDirectory(
          workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess),
          rawCwd,
        )
      } catch (err) {
        if (err instanceof WorkspaceError) return sendBotPeerError(reply, err.status, err.message)
        throw err
      }
      if (!grantStore.allowsProject(grant, resolvedCwd, 'create')) {
        return sendBotPeerError(reply, 403, 'bot_project_forbidden')
      }

      const provider = registry.get(req.body?.provider ?? '') ?? registry.default
      if (!provider) return sendBotPeerError(reply, 503, 'provider_unavailable')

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
      const effort = typeof req.body?.effort === 'string' && req.body.effort.trim() ? req.body.effort.trim() : undefined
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
              ...(effort ? { effort } : {}),
            },
            input,
            ...(sandbox ? { sandbox } : {}),
            approvalPolicy: safePolicy,
          })
        } else {
          await (lessonRecall
            ? lessonRecall.startTurn(provider, registered.id, input, {
                ...(typeof req.body?.model === 'string' && req.body.model ? { model: req.body.model } : {}),
                ...(effort ? { effort } : {}),
                ...(sandbox ? { sandbox } : {}),
                approvalPolicy: safePolicy,
              })
            : provider.startTurn(registered.id, input, {
                ...(typeof req.body?.model === 'string' && req.body.model ? { model: req.body.model } : {}),
                ...(effort ? { effort } : {}),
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
