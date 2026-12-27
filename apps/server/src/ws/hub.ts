/**
 * WebSocket hub: fans normalized AgentEvents out to browser clients and routes
 * client commands back into the provider.
 *
 * The browser only ever speaks the ClientMessage/ServerMessage protocol from
 * @aiveos/protocol — it has no idea Codex or Claude exist.
 */
import type { FastifyInstance } from 'fastify'
import type { AgentEvent, ApprovalRequest, ClientRequest, ServerMessage } from '@aiveos/protocol'
import { verifySession } from '../auth/jwt.js'
import { extractSessionToken } from '../auth/requestAuth.js'
import type { SocketSessionTracker } from '../auth/socketTracker.js'
import type { Config } from '../config.js'
import type { SessionColors } from '../providers/sessionColors.js'
import type { SessionFavorites } from '../providers/sessionFavorites.js'
import type { SessionUnread } from '../providers/sessionUnread.js'
import type { ConversationService } from '../conversations/service.js'
import type { BotPeerRuntime } from '../bots/peerRuntime.js'
import type { FirstTurnLessons } from '../memory/lessons.js'
import { emitRunnerNotify } from '../push/runnerNotifyBus.js'
import { registry } from '../providers/registry.js'
import type { AgentProvider } from '../providers/types.js'
import { handleHubClientMessage, type HubApprovals, type HubClient } from './hubCommands.js'

/**
 * Events worth pushing to every client regardless of subscription.
 *
 * `approval.resolved` belongs here for a reason that is easy to miss: the
 * REQUEST is global, so a client subscribed to nothing still sees the sheet —
 * but if only the resolution were filtered by subscription, that client would
 * be stuck with a sheet it can never dismiss, and its only escape would be a
 * reload. The two halves of an approval have to travel together.
 */
function isGlobal(event: AgentEvent): boolean {
  return (
    event.kind === 'session.status' ||
    event.kind === 'thread.title' ||
    event.kind === 'approval.requested' ||
    event.kind === 'approval.resolved'
  )
}

function threadIdOf(event: AgentEvent): string {
  if (event.kind === 'approval.requested') return event.approval.threadId
  if (event.kind === 'error') return event.threadId ?? ''
  return (event as { threadId: string }).threadId ?? ''
}

const MAX_HUB_BUFFERED_BYTES = 8 * 1024 * 1024

export function registerHub(
  app: FastifyInstance,
  config: Config,
  lessonRecall?: FirstTurnLessons,
  conversations?: ConversationService,
  sessionColors?: SessionColors,
  sessionFavorites?: SessionFavorites,
  botRuntime?: BotPeerRuntime,
  sessionUnread?: SessionUnread,
  socketTracker?: SocketSessionTracker,
): () => boolean {
  const clients = new Set<HubClient>()
  const activeSessions = new Set<string>()
  const runningThreads = new Set<string>()
  const threadTitles = new Map<string, string>()
  const turnStartTimes = new Map<string, number>()
  let startingTurns = 0

  /**
   * Approvals awaiting an answer, and who to ask for each.
   *
   * Kept here rather than read back from the providers so the hub can answer
   * the two questions it actually has: "what should a client that just
   * connected be told about?" and "which provider do I forward this decision
   * to?" — the latter matters because `answerApproval` carries no thread id,
   * only the approval's own id.
   */
  const approvals: HubApprovals = {
    pending: new Map<string, ApprovalRequest>(),
    owner: new Map<string, string>(),
  }

  const sendRaw = (client: HubClient, payload: string) => {
    if (client.socket.readyState !== 1) return
    if (client.socket.bufferedAmount > MAX_HUB_BUFFERED_BYTES) {
      clients.delete(client)
      try {
        client.socket.close(1013, 'client too slow')
      } catch {
        /* socket already closing */
      }
      return
    }
    try {
      client.socket.send(payload)
    } catch {
      /* socket died mid-send; the close handler will clean up */
    }
  }

  const send = (client: HubClient, message: ServerMessage) => sendRaw(client, JSON.stringify(message))

  const broadcastMessage = (message: ServerMessage) => {
    if (clients.size === 0) return
    const payload = JSON.stringify(message)
    for (const client of [...clients]) sendRaw(client, payload)
  }

  if (sessionColors)
    sessionColors.onChange = (threadId, color) => {
      broadcastMessage({ type: 'session.color', threadId, color })
    }
  if (sessionFavorites)
    sessionFavorites.onChange = (threadId, favorite) => {
      broadcastMessage({ type: 'session.favorite', threadId, favorite })
    }
  if (sessionUnread) {
    sessionUnread.onChange = (threadId, unread) => {
      broadcastMessage({ type: 'session.unread', threadId, unread })
    }
    sessionUnread.onSnapshot = (threadIds) => {
      broadcastMessage({ type: 'session.unread.snapshot', threadIds })
    }
  }
  const broadcast = (event: AgentEvent) => {
    if (event.kind === 'thread.title' && event.title) {
      threadTitles.set(event.threadId, event.title)
    }
    if (event.kind === 'approval.requested') {
      approvals.pending.set(event.approval.requestId, event.approval)
      const sessionTitle = threadTitles.get(event.approval.threadId)
      const isInput = event.approval.type === 'userInput'
      emitRunnerNotify({
        kind: 'approval',
        title: sessionTitle
          ? `${sessionTitle} · ${isInput ? '等待回复' : '等待审批'}`
          : isInput
            ? '等待你的回复'
            : '等待审批确认',
        body:
          event.approval.title || event.approval.reason || (isInput ? 'Agent 提出了问题等待回答' : '有操作需要你确认'),
        tag: `aiveos:approval:${event.approval.requestId}`,
        threadId: event.approval.threadId,
        requestId: event.approval.requestId,
        url: `/chat/${encodeURIComponent(event.approval.threadId)}`,
        ts: Date.now(),
      })
    } else if (event.kind === 'approval.resolved') {
      approvals.pending.delete(event.requestId)
      approvals.owner.delete(event.requestId)
      emitRunnerNotify({
        kind: 'dismiss',
        title: '',
        body: '',
        tag: `aiveos:approval:${event.requestId}`,
        threadId: event.threadId,
        requestId: event.requestId,
        ts: Date.now(),
      })
    } else if (event.kind === 'turn.started') {
      turnStartTimes.set(event.threadId, Date.now())
    } else if (event.kind === 'turn.completed' && (event.status === 'completed' || event.status === 'failed')) {
      const startedAt = turnStartTimes.get(event.threadId)
      turnStartTimes.delete(event.threadId)
      const durationSec = startedAt ? Math.round((Date.now() - startedAt) / 1000) : undefined
      const sessionTitle = threadTitles.get(event.threadId) || 'AiveOS 会话'
      emitRunnerNotify({
        kind: event.status === 'failed' ? 'failed' : 'completed',
        title: event.status === 'failed' ? `${sessionTitle} · 执行出错` : `${sessionTitle} · 任务完成`,
        body:
          event.status === 'failed'
            ? event.error?.message || '本轮任务执行失败，请查看详情。'
            : durationSec && durationSec >= 2
              ? `耗时 ${durationSec} 秒，点击查看结果。`
              : '本轮任务已完成，点击查看结果。',
        tag: `aiveos:turn:${event.threadId}:${event.turnId}`,
        threadId: event.threadId,
        url: `/chat/${encodeURIComponent(event.threadId)}`,
        ts: Date.now(),
      })
    }
    botRuntime?.onEvent(event)
    if (clients.size > 0) {
      const global = isGlobal(event)
      const tid = global ? '' : threadIdOf(event)
      let payload: string | undefined
      for (const client of [...clients]) {
        if (global || client.subscribed.has(tid)) {
          payload ??= JSON.stringify({ type: 'event', event })
          sendRaw(client, payload)
        }
      }
    }
    if (sessionUnread) {
      if (event.kind === 'turn.started') {
        runningThreads.add(event.threadId)
      } else if (event.kind === 'session.status') {
        if (event.status === 'working' || event.status === 'waitingApproval' || event.status === 'waitingInput') {
          runningThreads.add(event.threadId)
        } else if (runningThreads.delete(event.threadId)) {
          sessionUnread.set(event.threadId, true)
        }
      } else if (event.kind === 'turn.completed' && event.status !== 'inProgress') {
        runningThreads.delete(event.threadId)
        if (event.status === 'completed' || event.status === 'failed') {
          sessionUnread.set(event.threadId, true)
        }
      }
    }
  }

  /**
   * Abandon an approval that can no longer be answered, and tell everyone.
   */
  const discardApproval = (requestId: string): void => {
    const approval = approvals.pending.get(requestId)
    if (!approval) return
    // `broadcast` does the deleting, for both `pending` and `owner`.
    broadcast({ kind: 'approval.resolved', threadId: approval.threadId, requestId })
  }

  // One provider subscription per provider, fanned out to all clients.
  const unsubscribeByProvider = new Map<string, () => void>()
  const wireProvider = (provider: AgentProvider) => {
    if (unsubscribeByProvider.has(provider.id)) return
    unsubscribeByProvider.set(
      provider.id,
      provider.subscribe((event) => {
        // Every event names its thread, so this is where the routing index
        // learns about sessions nobody has listed — a turn started from
        // another device, say.
        registry.bind(provider.id, threadIdOf(event))
        if (event.kind === 'turn.started') lessonRecall?.forget(provider, event.threadId)
        if (event.kind === 'session.status') {
          const key = `${provider.id}:${event.threadId}`
          if (event.status === 'working' || event.status === 'waitingApproval' || event.status === 'waitingInput') {
            activeSessions.add(key)
          } else {
            activeSessions.delete(key)
          }
        }
        if (event.kind === 'approval.requested') {
          approvals.owner.set(event.approval.requestId, provider.id)
        }
        if (!conversations?.capture(provider, event)) broadcast(event)
      }),
    )
    app.log.info({ provider: provider.id }, 'hub attached to provider')
  }

  for (const provider of registry.list()) wireProvider(provider)
  conversations?.start(broadcast)

  // ---- liveness ----
  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.socket.terminate()
        clients.delete(client)
        continue
      }
      client.alive = false
      try {
        client.socket.ping()
      } catch {
        /* ignored */
      }
    }
  }, 30_000)
  heartbeat.unref?.()

  app.addHook('onClose', async () => {
    clearInterval(heartbeat)
    for (const unsub of unsubscribeByProvider.values()) unsub()
    for (const client of clients) client.socket.close()
    clients.clear()
  })

  // ------------------------------------------------------------- endpoint

  app.get('/ws', { websocket: true }, (socket, req) => {
    const token = extractSessionToken(req)
    if (!config.authDisabled) {
      if (!verifySession(config, token)) {
        socket.close(4401, 'unauthorized')
        return
      }
    }

    socketTracker?.track(socket, token)
    const client: HubClient = { socket, subscribed: new Set(), alive: true }
    clients.add(client)

    socket.on('pong', () => {
      client.alive = true
    })

    socket.on('close', () => clients.delete(client))
    socket.on('error', () => clients.delete(client))

    send(client, {
      type: 'hello',
      subscribed: [],
      pendingApprovalIds: [...approvals.pending.keys()],
      sessionColors: sessionColors?.snapshot(),
      sessionFavorites: sessionFavorites?.snapshot(),
      sessionUnread: sessionUnread?.snapshot(),
    })

    // Replay anything still blocked on a human.
    for (const approval of approvals.pending.values()) {
      send(client, { type: 'event', event: { kind: 'approval.requested', approval } })
    }

    socket.on('message', (raw: Buffer) => {
      let msg: ClientRequest
      try {
        msg = JSON.parse(raw.toString())
      } catch {
        send(client, { type: 'nack', requestId: '', ok: false, error: 'malformed JSON' })
        return
      }
      const starting = msg?.type === 'startTurn' || msg?.type === 'conversation.send'
      if (starting) {
        startingTurns++
        if ('threadId' in msg && typeof msg.threadId === 'string') {
          botRuntime?.recordHumanActivity(msg.threadId)
          sessionUnread?.set(msg.threadId, false)
        }
      }
      handleHubClientMessage(
        app,
        client,
        msg,
        send,
        approvals,
        discardApproval,
        lessonRecall,
        conversations,
        sessionColors,
        sessionFavorites,
        sessionUnread,
      )
        .catch((err) => {
          send(client, {
            type: 'nack',
            requestId: msg?.clientRequestId ?? '',
            ok: false,
            error: (err as Error).message,
          })
        })
        .finally(() => {
          if (starting) startingTurns--
        })
    })
  })
  return () =>
    startingTurns > 0 || activeSessions.size > 0 || approvals.pending.size > 0 || conversations?.hasInFlight() === true
}
