import type { AgentEvent, AgentItem } from '@aiveos/protocol'
import type { ChatState, Stream } from './types'

export interface EventApplyContext {
  get: () => ChatState
  set: (partial: Partial<ChatState>) => void
  indexItem: (itemId: string, turnId: string) => void
  turnErrorIds: Map<string, string>
  appendDelta: (itemId: string, channel: Stream['channel'], text: string) => void
  upsertItem: (item: AgentItem) => void
  withStreamedFallback: (item: AgentItem) => AgentItem
  deleteStream: (itemId: string) => void
  materializeAndClearStreams: () => void
  scheduleFlush: (deltaOnly?: boolean) => void
}

export function applyChatEvent(ctx: EventApplyContext, event: AgentEvent): void {
  // Ignore events for a thread we are not showing.
  const currentThread = ctx.get().threadId
  if (!currentThread || ('threadId' in event && event.threadId && event.threadId !== currentThread)) {
    return
  }

  switch (event.kind) {
    case 'delta':
      if (ctx.get().retryNotice) ctx.set({ retryNotice: null })
      ctx.appendDelta(event.itemId, event.channel, event.text)
      ctx.scheduleFlush(true)
      return

    case 'item.started':
    case 'item.updated':
    case 'item.completed': {
      ctx.indexItem(event.item.id, event.turnId)
      if (event.item.kind === 'error') ctx.turnErrorIds.set(event.turnId, event.item.id)
      ctx.upsertItem(event.kind === 'item.completed' ? ctx.withStreamedFallback(event.item) : event.item)
      if (event.kind === 'item.completed') {
        // The completed item is authoritative — drop any accumulated
        // deltas so we cannot drift from the server's final text. Anything
        // it left empty has already been folded in above.
        ctx.deleteStream(event.item.id)
      }
      ctx.scheduleFlush()
      return
    }

    case 'turn.started':
      ctx.set({
        turnId: event.turnId,
        turnStatus: 'inProgress',
        diff: '',
        retryNotice: null,
        ...(event.provider && {
          turnTargets: {
            ...ctx.get().turnTargets,
            [event.turnId]: { provider: event.provider, model: event.model },
          },
        }),
      })
      return

    case 'conversation.agentChanged':
      ctx.set({ commands: [], plan: [], diff: '', usage: null, retryNotice: null })
      return

    case 'turn.completed': {
      const state = ctx.get()
      if (event.status === 'failed' || event.error) {
        const message = event.error?.message || '代理执行失败，未返回具体原因。'
        if (!ctx.turnErrorIds.has(event.turnId)) {
          const id = `turn-error:${event.turnId}`
          ctx.turnErrorIds.set(event.turnId, id)
          ctx.indexItem(id, event.turnId)
          ctx.upsertItem({ kind: 'error', id, message })
        }
      }
      const focused = state.turnId === null || state.turnId === event.turnId
      const activeStatus =
        state.status === 'working' || state.status === 'waitingApproval' || state.status === 'waitingInput'
      ctx.set({
        ...(focused
          ? {
              retryNotice: null,
              turnId: event.turnId,
              turnStatus: event.status,
              ...(event.status !== 'inProgress' && activeStatus
                ? { status: event.status === 'failed' ? 'error' : 'idle' }
                : {}),
            }
          : {}),
        ...(event.status === 'inProgress'
          ? {}
          : {
              // The backend's own end time when it reports one (Codex), the
              // moment this screen learned the turn was over otherwise. A
              // later transcript read replaces it with the backend's value
              // in either case.
              turnTimes: {
                ...state.turnTimes,
                [event.turnId]: { ...state.turnTimes[event.turnId], completedAt: event.at ?? Date.now() },
              },
            }),
      })
      if (focused && event.status !== 'inProgress') {
        // A few app-server/model combinations finish the turn without a
        // useful item.completed payload. Preserve the last streamed text
        // in the already-started item before clearing its buffer.
        ctx.materializeAndClearStreams()
        ctx.scheduleFlush()
      }
      return
    }

    case 'session.status':
      ctx.set({ status: event.status })
      return

    case 'plan.updated':
      if (ctx.get().turnId && ctx.get().turnId !== event.turnId) return
      ctx.set({ plan: event.plan })
      return

    case 'diff.updated':
      if (ctx.get().turnId && ctx.get().turnId !== event.turnId) return
      ctx.set({ diff: event.diff })
      return

    // Was falling through to `default` and being dropped, which is why the
    // token counts the providers have been sending all along were invisible.
    case 'usage.updated':
      ctx.set({ usage: event.usage })
      return

    case 'commands.updated':
      ctx.set({ commands: event.commands })
      return

    case 'error':
      if (event.willRetry) {
        ctx.set({ retryNotice: event })
      } else {
        const turnId = event.turnId ?? ctx.get().turnId ?? 'session'
        const id = `turn-error:${turnId}`
        ctx.turnErrorIds.set(turnId, id)
        ctx.upsertItem({ kind: 'error', id, message: event.message })
        ctx.set({ status: 'error', retryNotice: null })
        ctx.scheduleFlush()
      }
      return

    default:
      return
  }
}
