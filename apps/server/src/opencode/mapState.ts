import type { AgentEvent, AgentItem, ApprovalRequest, SessionStatus, Usage } from '@aiveos/protocol'
import type { ImageStore } from '../images/store.js'
import type { formToApproval } from './permission.js'
import type { OpencodeForm, OpencodeModelRef, OpencodePermissionRequest, OpencodeTokenUsage } from './types.js'
import { asNumber, asRecord, asString } from './types.js'

export interface PendingPermission {
  kind: 'permission'
  sessionID: string
  requestId: string
  approval: ApprovalRequest
}

export interface PendingForm {
  kind: 'form'
  sessionID: string
  requestId: string
  approval: ApprovalRequest
  form: OpencodeForm
  plan: NonNullable<ReturnType<typeof formToApproval>>
}

export type PendingApproval = PendingPermission | PendingForm

export interface LiveSession {
  id: string
  turnId: string | null
  running: boolean
  status: SessionStatus
  userMessageID: string | null
  items: Map<string, AgentItem>
  text: Map<string, string>
  reasoning: Map<string, string>
  toolInput: Map<string, string>
  toolArgs: Map<string, Record<string, unknown>>
  toolNames: Map<string, string>
  toolInputEmitAt: Map<string, number>
  model: OpencodeModelRef | null
  lastUsage: Usage | null
  sessionTokens: number | undefined
  compactionId: string | null
  compactionText: string
  pending: Map<string, PendingApproval>
}

export interface MapperOptions {
  emit: (event: AgentEvent) => void
  cwdOf: (sessionID: string) => string | undefined
  contextWindowOf: (model: OpencodeModelRef | null) => number | undefined
  images?: ImageStore
  onLog?: (line: string) => void
}

export interface MapperHost {
  readonly opts: MapperOptions
  state(sessionID: string): LiveSession
  tracked(sessionID: string): boolean
  currentTurnId(sessionID: string): string
  startTurn(session: LiveSession, userMessageID: string | null, at: number): void
}

export const HIDDEN_AGENTS = new Set(['title', 'summary', 'compaction', 'checkpoint'])
export const TOOL_INPUT_THROTTLE_MS = 100
export const IGNORED_OPENCODE_EVENTS = new Set([
  'session.step.streamed',
  'session.permissions',
  'session.archived',
  'session.unarchived',
  'session.moved',
  'session.metadata.updated',
  'session.viewed',
  'session.inbox.delivery.changed',
  'command.updated',
  'filesystem.changed',
  'session.instructions.updated',
  'session.synthetic',
  'session.skill.activated',
  'session.forked',
  'session.agent.selected',
])

export function startLiveTurn(
  opts: MapperOptions,
  session: LiveSession,
  userMessageID: string | null,
  at: number,
): void {
  session.running = true
  session.status = 'working'
  session.turnId = `oc:turn:${userMessageID ?? `${session.id}:${at}`}`
  session.items.clear()
  clearTransientTurnBuffers(session)
  opts.emit({ kind: 'turn.started', threadId: session.id, turnId: session.turnId })
  emitStatus(opts, session, 'working')
}

export function endLiveTurn(
  opts: MapperOptions,
  session: LiveSession,
  at: number,
  status: 'completed' | 'failed' | 'interrupted',
  error?: string,
): void {
  const turnId = session.turnId
  if (!turnId || !session.running) {
    settleStatus(opts, session)
    return
  }
  session.running = false
  session.userMessageID = null
  session.status = status === 'failed' ? 'error' : 'idle'
  clearTransientTurnBuffers(session)
  opts.emit({
    kind: 'turn.completed',
    threadId: session.id,
    turnId,
    status,
    ...(error ? { error: { message: error } } : {}),
    at,
  })
  // A permission/form still on screen after its execution ended can never be
  // answered; leaving it there blocks the phone forever.
  for (const entry of session.pending.values()) {
    emitResolved(opts, session, entry.requestId)
  }
  session.pending.clear()
  emitStatus(opts, session, session.status)
}

export function handleSessionStatus(opts: MapperOptions, session: LiveSession, data: Record<string, unknown>): void {
  const status = asRecord(data.status)
  const type = status ? asString(status.type) : null
  if (status?.type === 'retry' || type === 'busy') {
    emitStatus(opts, session, 'working')
    return
  }
  if (type === 'idle') settleStatus(opts, session)
}

export function emptySession(id: string): LiveSession {
  return {
    id,
    turnId: null,
    running: false,
    status: 'idle',
    userMessageID: null,
    items: new Map(),
    text: new Map(),
    reasoning: new Map(),
    toolInput: new Map(),
    toolArgs: new Map(),
    toolNames: new Map(),
    toolInputEmitAt: new Map(),
    model: null,
    lastUsage: null,
    sessionTokens: undefined,
    compactionId: null,
    compactionText: '',
    pending: new Map(),
  }
}

export function clearTransientTurnBuffers(session: LiveSession): void {
  session.text.clear()
  session.reasoning.clear()
  session.toolInput.clear()
  session.toolArgs.clear()
  session.toolNames.clear()
  session.toolInputEmitAt.clear()
  session.compactionId = null
  session.compactionText = ''
}

/**
 * Tool arguments as an object.
 *
 * `tool.called` usually carries an object, but the streamed input and some
 * providers deliver a JSON string. Parsing both here keeps the card's
 * parameters visible regardless of which shape arrives first.
 */
export function parseToolArgs(value: unknown): Record<string, unknown> | null {
  const record = asRecord(value)
  if (record) return record
  if (typeof value !== 'string' || value.trim() === '') return null
  try {
    return asRecord(JSON.parse(value))
  } catch {
    return null
  }
}

export function usageFrom(
  tokens: OpencodeTokenUsage,
  contextWindow: number | undefined,
  sessionTokens: number | undefined,
): Usage {
  return {
    // Measured against the live service: cache is reported separately, so the
    // prompt is input + cache reads + cache writes. Codex includes the cache in
    // `input`; opencode does not.
    promptTokens: tokens.input + tokens.cache.read + tokens.cache.write,
    cachedTokens: tokens.cache.read,
    outputTokens: tokens.output,
    reasoningOutputTokens: tokens.reasoning,
    ...(sessionTokens === undefined ? {} : { sessionTokens }),
    ...(contextWindow ? { contextWindow } : {}),
  }
}

export function emitStatus(opts: MapperOptions, session: LiveSession, status: SessionStatus): void {
  // Waiting states outrank a backend that still calls itself busy.
  if (status !== 'waitingApproval' && status !== 'waitingInput' && session.pending.size > 0) return
  session.status = status
  opts.emit({ kind: 'session.status', threadId: session.id, status })
}

export function settleStatus(opts: MapperOptions, session: LiveSession): void {
  if (session.pending.size > 0) return
  emitStatus(opts, session, session.running ? 'working' : 'idle')
}

export function emitResolved(opts: MapperOptions, session: LiveSession, requestId: string): void {
  opts.emit({ kind: 'approval.resolved', threadId: session.id, requestId })
}

export function emitItem(
  opts: MapperOptions,
  session: LiveSession,
  turnId: string,
  item: AgentItem,
  kind: 'started' | 'updated' | 'completed',
): void {
  if (session.turnId === turnId) session.items.set(item.id, item)
  opts.emit({
    kind: `item.${kind}` as 'item.started' | 'item.updated' | 'item.completed',
    threadId: session.id,
    turnId,
    item,
  })
}

export function assistantMessage(
  host: MapperHost,
  data: Record<string, unknown>,
): { messageID: string; turnId: string } | null {
  const messageID = asString(data.assistantMessageID)
  const sessionID = asString(data.sessionID)
  if (!messageID || !sessionID) return null
  const session = host.state(sessionID)
  if (!session.running || !session.turnId) return null
  return { messageID, turnId: session.turnId }
}

export function ordinal(data: Record<string, unknown>): number {
  return asNumber(data.ordinal) ?? 0
}

export function parsePermission(data: Record<string, unknown>): OpencodePermissionRequest | null {
  const id = asString(data.id)
  const sessionID = asString(data.sessionID)
  const action = asString(data.action)
  const resources = Array.isArray(data.resources)
    ? data.resources.filter((value): value is string => typeof value === 'string')
    : null
  if (!id || !sessionID || !action || !resources) return null
  const source = asRecord(data.source)
  const sourceId = source ? asString(source.id) : null
  const sourceMessage = source ? asString(source.messageID) : null
  return {
    id,
    sessionID,
    action,
    resources,
    ...(typeof data.message === 'string' ? { message: data.message } : {}),
    ...(sourceId && sourceMessage ? { source: { type: 'tool', messageID: sourceMessage, id: sourceId } } : {}),
  }
}

export function parseForm(value: unknown): OpencodeForm | null {
  const record = asRecord(value)
  if (!record) return null
  const id = asString(record.id)
  const sessionID = asString(record.sessionID)
  const title = asString(record.title)
  const fields = Array.isArray(record.fields) ? record.fields : null
  if (!id || !sessionID || title === null || !fields) return null
  return {
    id,
    sessionID,
    title,
    fields: fields as OpencodeForm['fields'],
    ...(asRecord(record.metadata) ? { metadata: asRecord(record.metadata) as Record<string, unknown> } : {}),
  }
}
