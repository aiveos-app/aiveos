import { randomUUID } from 'node:crypto'
import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk'
import type { AgentEvent, ApprovalDecision, ApprovalRequest } from '@aiveos/protocol'
import { UnknownApprovalError } from '../providers/types.js'
import { encodeAgyAnswers, parseAgyQuestions } from './questions.js'
import { toolItemId } from './transcript.js'

interface PendingApproval {
  approval: ApprovalRequest
  answer: (decision: ApprovalDecision, answers?: string[][]) => void
  clear: () => void
  cancelTurn: () => Promise<void>
}

export class AgyApprovals {
  #pending = new Map<string, PendingApproval>()

  constructor(
    private emit: (event: AgentEvent) => void,
    private status: (threadId: string) => void,
  ) {}

  pendingStatus(threadId: string): 'waitingInput' | 'waitingApproval' | undefined {
    let status: 'waitingApproval' | undefined
    for (const { approval } of this.#pending.values()) {
      if (approval.threadId !== threadId) continue
      if (approval.type === 'userInput') return 'waitingInput'
      status = 'waitingApproval'
    }
    return status
  }

  request(
    threadId: string,
    turnId: string,
    params: RequestPermissionRequest,
    signal: AbortSignal,
    cancelTurn: () => Promise<void>,
  ) {
    const choices = new Map<ApprovalDecision, string>()
    for (const option of params.options) {
      // ACP's persistent allow rule may outlive this session. Only expose one-time decisions.
      if (option.kind === 'allow_once') choices.set('accept', option.optionId)
      if (option.kind === 'reject_once') choices.set('decline', option.optionId)
    }
    const tool = params.toolCall
    return this.#track<RequestPermissionResponse>(
      {
        threadId,
        turnId,
        itemId: toolItemId(turnId, tool.toolCallId),
        type: tool.kind === 'execute' ? 'command' : tool.kind === 'edit' ? 'fileChange' : 'permissions',
        title: tool.title ?? tool.name ?? 'Antigravity',
        detail: tool.rawInput == null ? undefined : JSON.stringify(tool.rawInput),
        availableDecisions: [...choices.keys(), 'cancel'],
      },
      signal,
      cancelTurn,
      { outcome: { outcome: 'cancelled' } },
      (decision) => {
        const optionId = choices.get(decision)
        if (!optionId) throw new Error('Antigravity 未提供此审批选项。')
        return { outcome: { outcome: 'selected', optionId } }
      },
    )
  }

  requestInput(
    threadId: string,
    turnId: string,
    params: CreateElicitationRequest,
    signal: AbortSignal,
    cancelTurn: () => Promise<void>,
  ): Promise<CreateElicitationResponse> {
    const fields = params.mode === 'form' ? parseAgyQuestions(params.requestedSchema) : undefined
    if (!fields) return Promise.resolve({ action: 'decline' })
    const toolCallId = 'toolCallId' in params && typeof params.toolCallId === 'string' ? params.toolCallId : undefined

    return this.#track<CreateElicitationResponse>(
      {
        threadId,
        turnId,
        itemId: toolCallId ? toolItemId(turnId, toolCallId) : `${turnId}:question`,
        type: 'userInput',
        title: params.message,
        questions: fields.map(({ question }) => question),
        availableDecisions: ['accept', 'decline', 'cancel'],
      },
      signal,
      cancelTurn,
      { action: 'cancel' },
      (decision, answers) => {
        if (decision === 'decline') return { action: 'decline' }
        if (decision !== 'accept') throw new Error('Antigravity 未提供此答复选项。')
        const content = encodeAgyAnswers(fields, answers)
        if (!content) throw new Error('请为每个 Antigravity 问题选择有效选项或输入回答。')
        return { action: 'accept', content }
      },
    )
  }

  #track<Response>(
    details: Omit<ApprovalRequest, 'requestId'>,
    signal: AbortSignal,
    cancelTurn: () => Promise<void>,
    cancelled: Response,
    respond: (decision: ApprovalDecision, answers?: string[][]) => Response,
  ): Promise<Response> {
    if (signal.aborted) return Promise.resolve(cancelled)
    const requestId = `agy:${randomUUID()}`
    const approval = { ...details, requestId }
    const { threadId } = approval
    return new Promise<Response>((resolve) => {
      const clear = () => settle(cancelled)
      const settle = (result: Response) => {
        if (!this.#pending.delete(requestId)) return
        signal.removeEventListener('abort', clear)
        resolve(result)
        this.emit({ kind: 'approval.resolved', threadId, requestId })
        this.status(threadId)
      }
      this.#pending.set(requestId, {
        approval,
        clear,
        cancelTurn,
        answer: (decision, answers) => settle(respond(decision, answers)),
      })
      signal.addEventListener('abort', clear, { once: true })
      this.emit({ kind: 'approval.requested', approval })
      this.status(threadId)
    })
  }

  async answer(requestId: string, decision: ApprovalDecision, answers?: string[][]) {
    const request = this.#pending.get(requestId)
    if (!request) throw new UnknownApprovalError(requestId)
    if (decision === 'cancel') {
      await request.cancelTurn()
      request.clear()
      return
    }
    request.answer(decision, answers)
  }

  clear(threadId: string) {
    for (const request of this.#pending.values()) {
      if (request.approval.threadId === threadId) request.clear()
    }
  }
}
