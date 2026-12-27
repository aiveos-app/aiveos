/**
 * Translation layer: Codex app-server notifications -> normalized AgentEvent.
 *
 * Everything Codex-specific about the event stream lives here and in its
 * sibling modules (`mapItems.ts`, `mapApprovals.ts`). The rest of the server
 * (and the entire web client) only sees AgentEvent.
 */
import type { AgentEvent, PlanStep, TurnStatus } from '@aiveos/protocol'
import {
  mapThreadStatus,
  mapUsage,
  normalizeItem,
  patchChangeKind,
  turnEpoch,
  type MapItemOptions,
} from './mapItems.js'

export { answersForQuestions, normalizeApproval, questionsFor } from './mapApprovals.js'
export {
  codexHandoffText,
  mapItemStatus,
  mapThreadStatus,
  mapUsage,
  normalizeItem,
  type MapItemOptions,
} from './mapItems.js'

// ----------------------------------------------------------- notifications

/**
 * Map one app-server notification to a normalized event.
 * Returns null for notifications we deliberately ignore.
 */
export function mapNotification(method: string, params: any, opts?: MapItemOptions): AgentEvent | null {
  switch (method) {
    case 'item/agentMessage/delta':
      return {
        kind: 'delta',
        threadId: params.threadId,
        turnId: params.turnId,
        itemId: params.itemId,
        channel: 'text',
        text: params.delta ?? '',
      }

    case 'item/reasoning/textDelta':
    case 'item/reasoning/summaryTextDelta':
      return {
        kind: 'delta',
        threadId: params.threadId,
        turnId: params.turnId,
        itemId: params.itemId,
        channel: 'reasoning',
        text: params.delta ?? '',
      }

    case 'item/commandExecution/outputDelta':
      return {
        kind: 'delta',
        threadId: params.threadId,
        turnId: params.turnId,
        itemId: params.itemId,
        channel: 'commandOutput',
        text: params.delta ?? '',
      }

    case 'item/started':
      return {
        kind: 'item.started',
        threadId: params.threadId,
        turnId: params.turnId,
        item: normalizeItem(params.item, opts),
      }

    case 'item/completed':
      return {
        kind: 'item.completed',
        threadId: params.threadId,
        turnId: params.turnId,
        item: normalizeItem(params.item, opts),
      }

    case 'item/fileChange/patchUpdated': {
      // Streams the diff for a fileChange item that already started.
      const changes = (params.changes ?? []).map((c: any) => ({
        path: c.path,
        kind: patchChangeKind(c.kind),
        diff: c.diff ?? '',
        movePath: c.kind?.movePath ?? null,
      }))
      return {
        kind: 'item.updated',
        threadId: params.threadId,
        turnId: params.turnId,
        item: { kind: 'fileChange', id: params.itemId, status: 'running', changes },
      }
    }

    case 'turn/started':
      return { kind: 'turn.started', threadId: params.threadId, turnId: params.turn?.id }

    case 'turn/completed':
      return {
        kind: 'turn.completed',
        threadId: params.threadId,
        turnId: params.turn?.id,
        status: (params.turn?.status ?? 'completed') as TurnStatus,
        error: params.turn?.error ? { message: params.turn.error.message ?? 'turn failed' } : null,
        at: turnEpoch(params.turn?.completedAt),
      }

    case 'turn/plan/updated':
      return {
        kind: 'plan.updated',
        threadId: params.threadId,
        turnId: params.turnId,
        explanation: params.explanation ?? null,
        plan: (params.plan ?? []) as PlanStep[],
      }

    case 'turn/diff/updated':
      return {
        kind: 'diff.updated',
        threadId: params.threadId,
        turnId: params.turnId,
        diff: params.diff ?? '',
      }

    case 'thread/status/changed':
      return {
        kind: 'session.status',
        threadId: params.threadId,
        status: mapThreadStatus(params.status),
      }

    case 'thread/name/updated':
      return {
        kind: 'thread.title',
        threadId: params.threadId,
        title: params.threadName ?? null,
      }

    case 'thread/tokenUsage/updated':
      return {
        kind: 'usage.updated',
        threadId: params.threadId,
        turnId: params.turnId,
        // The whole `tokenUsage`, not one of its breakdowns: `mapUsage` needs
        // both (`last` for the context, `total` for the session) plus the
        // context window, which lives beside them.
        usage: mapUsage(params.tokenUsage),
      }

    case 'serverRequest/resolved':
      return {
        kind: 'approval.resolved',
        threadId: params.threadId,
        requestId: String(params.requestId),
      }

    case 'error':
      return {
        kind: 'error',
        threadId: params.threadId,
        turnId: params.turnId,
        message: params.error?.message ?? 'unknown error',
        willRetry: params.willRetry,
      }

    case 'warning':
      return {
        kind: 'error',
        threadId: params.threadId,
        message: params.message ?? 'warning',
      }

    default:
      return null
  }
}
