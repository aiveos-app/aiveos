import type { ApprovalRequest } from '@aiveos/protocol'
import { beforeEach, expect, it } from 'vitest'
import { clearApprovalStores, receiveApprovals } from './approvals'
import {
  clearSessionStatuses,
  currentSessionStatusSeq,
  getLiveSessionStatus,
  hydrateSessionStatuses,
  receiveSessionStatusEvent,
} from './sessionStatus'

const approval = (id: string, threadId: string, type: ApprovalRequest['type'] = 'command'): ApprovalRequest => ({
  requestId: id,
  threadId,
  turnId: 'turn-1',
  itemId: 'item-1',
  type,
  title: 'test',
  availableDecisions: ['accept', 'decline'],
})

beforeEach(() => {
  clearApprovalStores()
  clearSessionStatuses()
})

it('tracks live status transitions from websocket events per runner scope', () => {
  receiveSessionStatusEvent('runner-a', { kind: 'session.status', threadId: 'bot-1', status: 'working' })
  expect(getLiveSessionStatus('runner-a', 'bot-1')).toBe('working')
  expect(getLiveSessionStatus('runner-b', 'bot-1')).toBeUndefined()

  const req = approval('req-1', 'bot-1', 'userInput')
  receiveApprovals({ type: 'event', event: { kind: 'approval.requested', approval: req } }, 'runner-a')
  receiveSessionStatusEvent('runner-a', { kind: 'approval.requested', approval: req })
  expect(getLiveSessionStatus('runner-a', 'bot-1')).toBe('waitingInput')

  receiveApprovals(
    { type: 'event', event: { kind: 'approval.resolved', threadId: 'bot-1', requestId: 'req-1' } },
    'runner-a',
  )
  receiveSessionStatusEvent('runner-a', { kind: 'approval.resolved', threadId: 'bot-1', requestId: 'req-1' })
  expect(getLiveSessionStatus('runner-a', 'bot-1')).toBe('working')

  receiveSessionStatusEvent('runner-a', {
    kind: 'turn.completed',
    threadId: 'bot-1',
    turnId: 'turn-1',
    status: 'completed',
  })
  expect(getLiveSessionStatus('runner-a', 'bot-1')).toBe('idle')

  receiveSessionStatusEvent('runner-a', {
    kind: 'error',
    threadId: 'bot-1',
    message: 'boom',
    willRetry: false,
  })
  expect(getLiveSessionStatus('runner-a', 'bot-1')).toBe('error')
})

it('hydrates initial status without overwriting fresher websocket events', () => {
  const seqAtStart = currentSessionStatusSeq()
  receiveSessionStatusEvent('runner-a', { kind: 'session.status', threadId: 'bot-1', status: 'working' })

  hydrateSessionStatuses(
    [
      { scope: 'runner-a', sessionId: 'bot-1', status: 'idle' },
      { scope: 'runner-a', sessionId: 'bot-2', status: 'error' },
    ],
    seqAtStart,
  )

  expect(getLiveSessionStatus('runner-a', 'bot-1')).toBe('working')
  expect(getLiveSessionStatus('runner-a', 'bot-2')).toBe('error')
})
