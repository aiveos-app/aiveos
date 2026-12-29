import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import type { ApprovalRequest, ClientRequest, ServerMessage } from '@aiveos/protocol'
import type { ConversationService } from '../conversations/service.js'
import type { FirstTurnLessons } from '../memory/lessons.js'
import { registry } from '../providers/registry.js'
import type { SessionColors } from '../providers/sessionColors.js'
import type { SessionFavorites } from '../providers/sessionFavorites.js'
import type { SessionUnread } from '../providers/sessionUnread.js'
import { UnknownApprovalError, type TurnOptions } from '../providers/types.js'

export interface HubClient {
  socket: WebSocket
  /** Threads this client wants events for. */
  subscribed: Set<string>
  alive: boolean
}

export interface HubApprovals {
  pending: Map<string, ApprovalRequest>
  owner: Map<string, string>
}

export async function handleHubClientMessage(
  app: FastifyInstance,
  client: HubClient,
  msg: ClientRequest,
  send: (client: HubClient, message: ServerMessage) => void,
  approvals: HubApprovals,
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
    case 'conversation.steer': {
      if (!conversations) throw new Error('Conversation switching is unavailable')
      await conversations.steerQueued(msg.threadId, msg.operationId)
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
