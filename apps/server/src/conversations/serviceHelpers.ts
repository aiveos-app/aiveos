import { createHash } from 'node:crypto'
import type {
  AgentEvent,
  AgentInput,
  AgentItem,
  ClientMessage,
  ConversationOperationSummary,
  SessionSummary,
  TranscriptTurn,
} from '@aiveos/protocol'
import type { AgentProvider, SessionMcpServer, TurnOptions, TurnPermissions } from '../providers/types.js'
import type { StoredSessionSummary } from './schema.js'
import type { ConversationStore } from './store.js'

export type ConversationSend = Extract<ClientMessage, { type: 'conversation.send' }>
export type Operation = ReturnType<ConversationStore['listOperations']>[number]
export type Binding = NonNullable<ReturnType<ConversationStore['getBinding']>>
export type Conversation = NonNullable<ReturnType<ConversationStore['get']>>
export type TurnCompletion = Extract<AgentEvent, { kind: 'turn.completed' }>

export interface DispatchEntry {
  id: string
  binding: Binding
  events: AgentEvent[]
}

export interface ConversationServiceOptions {
  provider(id: string): AgentProvider | undefined
  locate(id: string): Promise<AgentProvider | undefined>
  checkDirectory(cwd: string): Promise<string>
  handoffDirectory?: string
  imagePath?(token: string): string | undefined
  resolveSessionMcp?(conversationId: string): SessionMcpServer | undefined
  onBindingCreated?(conversationId: string, binding: { nativeSessionId: string; provider: string; cwd: string }): void
  startTurn(
    provider: AgentProvider,
    id: string,
    input: AgentInput[],
    options: TurnOptions,
  ): ReturnType<AgentProvider['startTurn']>
  warn(error: unknown, message: string): void
}

export interface ServiceRuntime {
  readonly store: ConversationStore
  readonly options: ConversationServiceOptions
  readonly importEvents: Map<string, AgentEvent[]>
  readonly dispatch: Map<string, DispatchEntry>
  readonly receiptSince: Map<string, number>
  readonly lastEventAt: Map<string, number>
  isStopping(): boolean
  scope(provider: AgentProvider): string
  get(id: string): Conversation | undefined
  register(provider: AgentProvider, summary: SessionSummary): SessionSummary
  restorePreview(summary: StoredSessionSummary): void
  publish(event: AgentEvent): void
  publishTitleChange(previous: StoredSessionSummary, current: StoredSessionSummary): void
  publishOperation(operation: Operation): ConversationOperationSummary
  updateOperation(operation: Operation, patch: Parameters<ConversationStore['updateOperation']>[2]): void
  schedule(id: string, delay?: number): void
  applyEvent(binding: Binding, event: AgentEvent, broadcast?: boolean, loadedConversation?: Conversation): void
  finishTurn(binding: Binding, event: TurnCompletion, broadcast?: boolean): void
  saveNativeTurn(binding: Binding, turn: TranscriptTurn): void
}

export const ACTIVE = new Set(['working', 'waitingInput', 'waitingApproval'])
export const BUSY = new Set(['dispatching', 'accepted', 'uncertain'])
export const SANDBOXES = new Set(['read-only', 'workspace-write', 'danger-full-access'])
export const POLICIES = new Set(['untrusted', 'on-request', 'never', 'auto', 'accept-edits', 'plan'])
export const ID = /^[a-zA-Z0-9_-]{1,128}$/
export const PENDING_RECEIPT_MS = 90_000
export const QUIET_RECONCILE_MS = 15_000
export const UNTITLED = new Set(['', 'new session', 'untitled', '未命名会话'])
export const MAX_TITLE_LENGTH = 60

export function hasTitle(summary: StoredSessionSummary): boolean {
  return summary.manuallyNamed === true || !UNTITLED.has(summary.title.trim().toLowerCase())
}

export function displayTitle(summary: StoredSessionSummary): string {
  if (hasTitle(summary)) return summary.title
  const characters = Array.from(summary.preview.trim().replace(/\s+/g, ' '))
  if (characters.length <= MAX_TITLE_LENGTH) return characters.join('')
  return characters.slice(0, MAX_TITLE_LENGTH - 1).join('') + '…'
}

export function displaySummary(summary: StoredSessionSummary): SessionSummary {
  const { manuallyNamed: _manuallyNamed, ...publicSummary } = summary
  return { ...publicSummary, title: displayTitle(summary) }
}

export function messagePreview(text: string, hasImages: boolean): string {
  return text.trim().slice(0, 180) || (hasImages ? '图片会话' : '')
}

export function targetOf(summary: SessionSummary) {
  return { provider: summary.provider, model: summary.model }
}

export function sameTarget(a: ReturnType<typeof targetOf>, b: ReturnType<typeof targetOf>): boolean {
  return a.provider === b.provider && (a.model ?? null) === (b.model ?? null)
}

export function logicalId(binding: Binding, nativeId: string): string {
  if (binding.nativeSessionId === binding.conversationId) return nativeId
  return (
    'native:' +
    createHash('sha256')
      .update(JSON.stringify([binding.id, nativeId]))
      .digest('hex')
  )
}

export function publicItem(binding: Binding, item: AgentItem): AgentItem {
  return { ...item, id: logicalId(binding, item.id) }
}

export function eventThreadId(event: AgentEvent): string | undefined {
  return event.kind === 'approval.requested' ? event.approval.threadId : event.threadId
}

export function resolvePermissions(conversation: Conversation, operation: Operation): TurnPermissions {
  const { approvalPolicy: requested, sandbox: requestedSandbox } = operation.target
  const sourcePolicy = requested ?? conversation.summary.approvalPolicy ?? 'on-request'
  const sandbox = requestedSandbox ?? conversation.summary.sandbox ?? 'workspace-write'
  if (conversation.summary.provider === operation.target.provider) return { approvalPolicy: sourcePolicy, sandbox }
  // A cross-agent full-access grant must come from the send targeting that agent.
  if (requested === 'never' && requestedSandbox === 'danger-full-access') return { approvalPolicy: 'never', sandbox }
  if (sandbox === 'read-only') return { approvalPolicy: 'untrusted', sandbox }
  if (
    requestedSandbox === 'workspace-write' &&
    (requested === 'accept-edits' || requested === 'plan' || requested === 'auto')
  )
    return { approvalPolicy: requested, sandbox }
  return { approvalPolicy: 'on-request', sandbox: sandbox === 'danger-full-access' ? 'workspace-write' : sandbox }
}

export function toOperationSummary(operation: Operation): ConversationOperationSummary {
  const { provider, model, effort, useDefaultModel } = operation.target
  const text = operation.input.find(
    (entry): entry is Extract<AgentInput, { type: 'text' }> => entry.type === 'text' && Boolean(entry.text.trim()),
  )
  const preview = text?.text.trim().slice(0, 160)
  return {
    id: operation.id,
    queuePosition: operation.queuePosition ?? operation.seq,
    target: { provider, model, effort, useDefaultModel },
    status: operation.status,
    ...(operation.nativeTurnId ? { submitted: true } : {}),
    ...(preview ? { preview } : {}),
    ...(operation.turnId ? { turnId: operation.turnId } : {}),
    ...(operation.turnId && operation.target.effectivePermissions
      ? { effectivePermissions: operation.target.effectivePermissions }
      : {}),
    ...(operation.error ? { error: operation.error } : {}),
    ...(operation.status === 'failed' && !operation.turnId ? { retryable: true } : {}),
  }
}

export function validateEnqueueMessage(message: ConversationSend, supports: (id: string) => boolean): void {
  if (typeof message.clientMessageId !== 'string' || !ID.test(message.clientMessageId)) {
    throw new Error('Invalid conversation message ID')
  }
  const { target, input } = message
  if (!target || typeof target.provider !== 'string' || !supports(target.provider)) {
    throw new Error('The selected agent does not support conversation switching')
  }
  if (
    (target.model !== undefined && (typeof target.model !== 'string' || target.model.length > 256)) ||
    (target.effort !== undefined && (typeof target.effort !== 'string' || target.effort.length > 64)) ||
    (target.useDefaultModel !== undefined && typeof target.useDefaultModel !== 'boolean') ||
    (target.useDefaultModel && !!target.model) ||
    (message.sandbox !== undefined && !SANDBOXES.has(message.sandbox)) ||
    (message.approvalPolicy !== undefined && !POLICIES.has(message.approvalPolicy)) ||
    !Array.isArray(input) ||
    !input.length ||
    input.length > 32 ||
    input.some(
      (part) =>
        !part ||
        !(
          (part.type === 'text' && typeof part.text === 'string') ||
          (part.type === 'image' && typeof part.url === 'string')
        ),
    )
  ) {
    throw new Error('Invalid conversation input or model')
  }
}
