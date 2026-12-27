/**
 * WebSocket hub: fans normalized AgentEvents out to browser clients and routes
 * client commands back into the provider.
 *
 * The browser only ever speaks the ClientMessage/ServerMessage protocol from
 * @aiveos/protocol — it has no idea Codex or Claude exist.
 */
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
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
import { registry } from '../providers/registry.js'
import { UnknownApprovalError, type AgentProvider, type TurnOptions } from '../providers/types.js'

interface Client {
  socket: WebSocket
  /** Threads this client wants events for. */
  subscribed: Set<string>
  alive: boolean
}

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
  const clients = new Set<Client>()
  const activeSessions = new Set<string>()
  const runningThreads = new Set<string>()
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
  const approvals = {
    pending: new Map<string, ApprovalRequest>(),
    owner: new Map<string, string>(),
  }

  const sendRaw = (client: Client, payload: string) => {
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

  const send = (client: Client, message: ServerMessage) => sendRaw(client, JSON.stringify(message))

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
    if (event.kind === 'approval.requested') {
      approvals.pending.set(event.approval.requestId, event.approval)
    } else if (event.kind === 'approval.resolved') {
      approvals.pending.delete(event.requestId)
      approvals.owner.delete(event.requestId)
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
   *
   * Deleting the entry alone is not enough, and that is the whole point of this
   * function. The sheet on screen only closes on `approval.resolved`, and every
   * new connection is served `approvals.pending` — so an entry that is merely
   * deleted leaves the phone holding a sheet it can never dismiss, and hands
   * the same sheet to the next client that connects. Delete and broadcast have
   * to happen together, which is why they are not spelled out at the call
   * sites.
   *
   * The thread id comes off the stored request rather than from the caller: the
   * `answerApproval` message carries only the approval's own id.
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
    const client: Client = { socket, subscribed: new Set(), alive: true }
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

    // Replay anything still blocked on a human. Without this, reloading the
    // page mid-approval loses the sheet: the turn is still suspended inside
    // `canUseTool` waiting for an answer nobody can now give, and the session
    // sits in "waiting for approval" forever. Replayed as ordinary events so
    // the client's existing reducer handles them; it dedupes by requestId, so
    // a client that already had the sheet is unaffected.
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
      handleClientMessage(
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

function threadIdOf(event: AgentEvent): string {
  if (event.kind === 'approval.requested') return event.approval.threadId
  if (event.kind === 'error') return event.threadId ?? ''
  return (event as { threadId: string }).threadId ?? ''
}

async function handleClientMessage(
  app: FastifyInstance,
  client: Client,
  msg: ClientRequest,
  send: (client: Client, message: ServerMessage) => void,
  approvals: { pending: Map<string, ApprovalRequest>; owner: Map<string, string> },
  discardApproval: (requestId: string) => void,
  lessonRecall?: FirstTurnLessons,
  conversations?: ConversationService,
  sessionColors?: SessionColors,
  sessionFavorites?: SessionFavorites,
  sessionUnread?: SessionUnread,
): Promise<void> {
  // The id must be the one the client sent — echoing a literal command name
  // here would leave the client waiting on a reply it can never match. It is
  // read from `clientRequestId`, not `requestId`: the latter belongs to the
  // `answerApproval` payload and holds the id of the approval being answered.
  const reply = (data?: unknown) => send(client, { type: 'ack', requestId: msg.clientRequestId ?? '', ok: true, data })

  switch (msg.type) {
    case 'session.color':
      if (!sessionColors) throw new Error('Session colors unavailable')
      sessionColors.set(msg.threadId, msg.color)
      reply()
      return
    case 'session.favorite':
      if (!sessionFavorites) throw new Error('Session favorites unavailable')
      reply(sessionFavorites.set(msg.threadId, msg.favorite))
      return
    case 'session.unread':
      if (!sessionUnread) throw new Error('Session unread unavailable')
      reply(sessionUnread.set(msg.threadId, Boolean(msg.unread)))
      return
    case 'session.unread.clearAll':
      if (!sessionUnread) throw new Error('Session unread unavailable')
      reply(sessionUnread.clearAll(Array.isArray(msg.threadIds) ? msg.threadIds : undefined))
      return
    case 'ping':
      send(client, { type: 'pong' })
      return

    case 'subscribe': {
      client.subscribed.add(msg.threadId)
      if (conversations?.get(msg.threadId)) {
        await conversations.attach(msg.threadId)
        reply()
        return
      }
      if (conversations?.isChild(msg.threadId)) throw new Error('Session not found')
      // Ensure the backend is actually streaming for this thread; for Codex
      // that re-establishes a server-side subscription after an app-server
      // restart, and for both providers it replays a turn that is still
      // running — which is how a reloaded page gets the live turn back.
      const provider = await registry.forSession(msg.threadId)
      if (provider) {
        await provider.resumeSession(msg.threadId).catch((err) => {
          app.log.warn({ err, threadId: msg.threadId }, 'resume on subscribe failed')
        })
      }
      reply()
      return
    }

    case 'unsubscribe':
      client.subscribed.delete(msg.threadId)
      reply()
      return

    case 'startTurn': {
      const options: TurnOptions = {
        model: msg.model,
        effort: msg.effort,
        approvalPolicy: msg.approvalPolicy,
        sandbox: msg.sandbox,
      }
      if (conversations?.get(msg.threadId)) {
        client.subscribed.add(msg.threadId)
        reply(await conversations.startLegacy(msg.threadId, msg.input, options))
        return
      }
      if (conversations?.isChild(msg.threadId)) throw new Error('Session not found')
      const provider = await registry.forSession(msg.threadId)
      if (!provider) throw new Error('no provider available')
      const { turnId } = await (lessonRecall
        ? lessonRecall.startTurn(provider, msg.threadId, msg.input, options)
        : provider.startTurn(msg.threadId, msg.input, options))
      client.subscribed.add(msg.threadId)
      reply({ turnId })
      return
    }

    case 'conversation.send': {
      if (!conversations) throw new Error('Conversation switching is unavailable')
      client.subscribed.add(msg.threadId)
      const operation = await conversations.enqueue(msg)
      reply({ operationId: operation.id, status: operation.status })
      return
    }
    case 'conversation.cancel': {
      if (!conversations) throw new Error('Conversation switching is unavailable')
      conversations.cancel(msg.threadId, msg.operationId)
      reply()
      return
    }
    case 'conversation.confirm': {
      if (!conversations) throw new Error('Conversation switching is unavailable')
      reply(await conversations.confirmSend(msg.threadId, msg.clientMessageId))
      return
    }
    case 'conversation.resolve': {
      if (!conversations) throw new Error('Conversation switching is unavailable')
      await conversations.resolve(msg.threadId, msg.operationId, msg.action)
      reply()
      return
    }
    case 'conversation.retry': {
      if (!conversations) throw new Error('Conversation switching is unavailable')
      const operation = await conversations.retry(msg.threadId, msg.operationId, msg.clientMessageId)
      reply({ operationId: operation.id, status: operation.status })
      return
    }

    case 'steer': {
      if (conversations?.get(msg.threadId)) {
        const route = conversations.nativeRoute(msg.threadId, msg.turnId, msg.target)
        await route.provider.steer(route.threadId, route.turnId, msg.input)
        reply()
        return
      }
      if (conversations?.isChild(msg.threadId)) throw new Error('Session not found')
      const provider = await registry.forSession(msg.threadId)
      if (!provider) throw new Error('no provider available')
      await provider.steer(msg.threadId, msg.turnId, msg.input)
      reply()
      return
    }

    case 'interrupt': {
      if (conversations?.get(msg.threadId)) {
        const route = conversations.nativeRoute(msg.threadId, msg.turnId)
        await route.provider.interrupt(route.threadId, route.turnId)
        reply()
        return
      }
      if (conversations?.isChild(msg.threadId)) throw new Error('Session not found')
      const provider = await registry.forSession(msg.threadId)
      if (!provider) throw new Error('no provider available')
      await provider.interrupt(msg.threadId, msg.turnId)
      reply()
      return
    }

    case 'answerApproval': {
      // Routed by owner rather than by thread: the message carries only the
      // approval's id, and it may answer a request for a session this client
      // never subscribed to — approvals are broadcast globally on purpose.
      const ownerId = approvals.owner.get(msg.requestId)
      const provider = ownerId ? registry.get(ownerId) : undefined
      if (!provider) {
        // The hub recorded no owner: this request is already gone (a `reload`
        // that raced the resolution, a server restart that cleared the maps),
        // or the provider that owned it no longer exists. Either way no answer
        // can ever be delivered — so close the sheet everywhere instead of
        // leaving the phone holding one it cannot dismiss.
        discardApproval(msg.requestId)
        throw new UnknownApprovalError(msg.requestId)
      }
      try {
        // `answers` only means something to a provider that asked a question; a
        // provider whose sheet is a verdict ignores it, so it is passed
        // straight through rather than branched on here.
        await provider.answerApproval(msg.requestId, msg.decision, msg.answers)
      } catch (err) {
        // A provider that does not hold the request can never accept an answer
        // for it — the turn ended while the sheet was up, or the CLI child for
        // that turn exited. Same cleanup as above.
        //
        // Every OTHER failure deliberately leaves the entry alone: the approval
        // is still live, only the answer failed to land, and dropping the sheet
        // would leave the turn blocked with nothing on screen to unblock it.
        if (err instanceof UnknownApprovalError) discardApproval(msg.requestId)
        throw err
      }
      reply()
      return
    }

    default: {
      const exhaustive: never = msg
      throw new Error(`unknown message type: ${JSON.stringify(exhaustive)}`)
    }
  }
}
