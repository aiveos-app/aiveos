import type { AgentItem, Usage } from '@aiveos/protocol'
import {
  assistantMessage,
  emitItem,
  emitResolved,
  emitStatus,
  ordinal,
  parseForm,
  parsePermission,
  settleStatus,
  usageFrom,
  type LiveSession,
  type MapperHost,
} from './mapState.js'
import { formToApproval, permissionToApproval } from './permission.js'
import { userItem } from './transcript.js'
import type { OpencodeEventFrame, OpencodeInboxUser, OpencodeTokenUsage } from './types.js'
import { asNumber, asRecord, asString, asStructuredError, asTokenUsage } from './types.js'

export function emitUserItem(
  host: MapperHost,
  session: LiveSession,
  inboxID: string,
  payload: OpencodeInboxUser['payload'],
  at: number,
  turnId: string,
): void {
  const item = userItem({ ...payload, type: 'user', id: inboxID, time: { created: at } }, host.opts.images)
  emitItem(host.opts, session, turnId, item, 'started')
}

export function handleInbox(
  host: MapperHost,
  session: LiveSession,
  data: Record<string, unknown>,
  delivered: boolean,
): void {
  const inboxID = asString(data.inboxID)
  if (!inboxID) return
  const item = asRecord(data.item)
  const payload = item ? asRecord(item.payload) : null
  const delivery = item ? asString(item.delivery) : null
  const at = item ? (asNumber(asRecord(item.time)?.created) ?? Date.now()) : Date.now()
  if (!delivered) {
    if (item?.type !== 'user' || typeof payload?.text !== 'string') return
    if (!session.running) session.userMessageID ??= inboxID
    const turnId = delivery === 'steer' && session.running && session.turnId ? session.turnId : `oc:turn:${inboxID}`
    emitUserItem(
      host,
      session,
      inboxID,
      {
        text: payload.text,
        files: Array.isArray(payload.files) ? payload.files : undefined,
        metadata: asRecord(payload.metadata) ?? undefined,
      },
      at,
      turnId,
    )
    return
  }
  // Delivered starts the execution. For a queued message the item was already
  // emitted under `oc:turn:<inboxID>`, which is exactly the id this turn gets.
  session.userMessageID = inboxID
  if (!session.running) host.startTurn(session, inboxID, at)
}

export function handlePermissionAsked(
  host: MapperHost,
  data: Record<string, unknown>,
  frame: OpencodeEventFrame,
): void {
  const request = parsePermission(data)
  if (!request) return
  if (!host.tracked(request.sessionID)) return
  const session = host.state(request.sessionID)
  const approval = permissionToApproval(request, {
    turnId: host.currentTurnId(session.id),
    cwd: host.opts.cwdOf(session.id),
  })
  if (session.pending.has(approval.requestId)) return
  session.pending.set(approval.requestId, {
    kind: 'permission',
    sessionID: session.id,
    requestId: approval.requestId,
    approval,
  })
  host.opts.emit({ kind: 'approval.requested', approval })
  emitStatus(host.opts, session, 'waitingApproval')
  void frame
}

export function handleFormCreated(host: MapperHost, data: Record<string, unknown>, frame: OpencodeEventFrame): void {
  const form = parseForm(data.form)
  if (!form) return
  if (!host.tracked(form.sessionID)) return
  const session = host.state(form.sessionID)
  const plan = formToApproval(form, {
    turnId: host.currentTurnId(session.id),
    cwd: host.opts.cwdOf(session.id),
  })
  if (!plan) {
    // No sheet can be rendered, so do not claim a waiting state the phone
    // cannot clear. The error tells the operator to answer in opencode.
    host.opts.emit({
      kind: 'error',
      threadId: session.id,
      message: '该表单包含手机无法回答的字段，请在 opencode 客户端回答',
    })
    return
  }
  if (session.pending.has(plan.approval.requestId)) return
  session.pending.set(plan.approval.requestId, {
    kind: 'form',
    sessionID: session.id,
    requestId: plan.approval.requestId,
    approval: plan.approval,
    form,
    plan,
  })
  host.opts.emit({ kind: 'approval.requested', approval: plan.approval })
  emitStatus(host.opts, session, 'waitingInput')
  void frame
}

export function resolveById(host: MapperHost, session: LiveSession, id: string | null, prefix: string): void {
  if (!id) return
  const requestId = prefix + id
  if (!session.pending.has(requestId)) return
  session.pending.delete(requestId)
  emitResolved(host.opts, session, requestId)
  settleStatus(host.opts, session)
}

export function handleTextStart(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const message = assistantMessage(host, data)
  if (!message) return
  const id = `oc:text:${message.messageID}:${ordinal(data)}`
  session.text.set(id, '')
  emitItem(host.opts, session, message.turnId, { kind: 'message', id, role: 'assistant', text: '' }, 'started')
}

export function handleTextDelta(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const message = assistantMessage(host, data)
  if (!message) return
  const id = `oc:text:${message.messageID}:${ordinal(data)}`
  const delta = asString(data.delta) ?? ''
  const text = (session.text.get(id) ?? '') + delta
  session.text.set(id, text)
  // Keep in-memory item updated for reconnect replay without broadcasting full text per token.
  if (session.turnId === message.turnId) {
    session.items.set(id, { kind: 'message', id, role: 'assistant', text })
  }
  host.opts.emit({
    kind: 'delta',
    threadId: session.id,
    turnId: message.turnId,
    itemId: id,
    channel: 'text',
    text: delta,
  })
}

export function handleTextEnd(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const message = assistantMessage(host, data)
  if (!message) return
  const id = `oc:text:${message.messageID}:${ordinal(data)}`
  const text = asString(data.text) ?? session.text.get(id) ?? ''
  session.text.set(id, text)
  emitItem(host.opts, session, message.turnId, { kind: 'message', id, role: 'assistant', text }, 'completed')
}

export function handleReasonStart(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const message = assistantMessage(host, data)
  if (!message) return
  const id = `oc:reasoning:${message.messageID}:${ordinal(data)}`
  session.reasoning.set(id, '')
  emitItem(host.opts, session, message.turnId, { kind: 'reasoning', id, summary: [], content: [''] }, 'started')
}

export function handleReasonDelta(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const message = assistantMessage(host, data)
  if (!message) return
  const id = `oc:reasoning:${message.messageID}:${ordinal(data)}`
  const delta = asString(data.delta) ?? ''
  const text = (session.reasoning.get(id) ?? '') + delta
  session.reasoning.set(id, text)
  host.opts.emit({
    kind: 'delta',
    threadId: session.id,
    turnId: message.turnId,
    itemId: id,
    channel: 'reasoning',
    text: delta,
  })
}

export function handleReasonEnd(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const message = assistantMessage(host, data)
  if (!message) return
  const id = `oc:reasoning:${message.messageID}:${ordinal(data)}`
  const text = asString(data.text) ?? session.reasoning.get(id) ?? ''
  session.reasoning.set(id, text)
  emitItem(host.opts, session, message.turnId, { kind: 'reasoning', id, summary: [], content: [text] }, 'completed')
}

export function handleShell(
  host: MapperHost,
  session: LiveSession,
  data: Record<string, unknown>,
  ended: boolean,
): void {
  const shell = asRecord(data.shell)
  if (!shell) return
  const shellID = asString(shell.id)
  if (!shellID) return
  const command = asString(shell.command) ?? ''
  const output = asRecord(data.output)
  const text = output ? (asString(output.output) ?? '') : ''
  const exit = asNumber(shell.exit) ?? asNumber(output?.exit)
  const status: 'running' | 'done' | 'failed' = ended
    ? exit === undefined || exit === 0
      ? 'done'
      : 'failed'
    : 'running'
  const item: AgentItem = {
    kind: 'command',
    id: `oc:shell:${shellID}`,
    command,
    status,
    output: text,
    ...(typeof exit === 'number' ? { exitCode: exit } : {}),
  }
  const turnId = session.turnId ?? `oc:turn:${session.id}`
  emitItem(host.opts, session, turnId, item, ended ? 'completed' : 'started')
}

export function handleCompactionStart(
  host: MapperHost,
  session: LiveSession,
  data: Record<string, unknown>,
  frame: OpencodeEventFrame,
): void {
  const inputID = asString(data.inputID)
  const id = `oc:compaction:${inputID ?? frame.id}`
  session.compactionId = id
  session.compactionText = ''
  const turnId = session.turnId ?? `oc:turn:${session.id}`
  emitItem(
    host.opts,
    session,
    turnId,
    {
      kind: 'compaction',
      id,
      status: 'running',
      ...(asString(data.reason) === 'manual' || asString(data.reason) === 'auto'
        ? { trigger: asString(data.reason) as 'manual' | 'auto' }
        : {}),
    },
    'started',
  )
}

export function handleCompactionDelta(session: LiveSession, data: Record<string, unknown>): void {
  const id = session.compactionId
  if (!id) return
  session.compactionText += asString(data.text) ?? ''
}

export function handleCompactionEnd(
  host: MapperHost,
  session: LiveSession,
  data: Record<string, unknown>,
  status: 'done' | 'failed',
): void {
  const id = session.compactionId ?? `oc:compaction:${session.id}`
  const turnId = session.turnId ?? `oc:turn:${session.id}`
  emitItem(
    host.opts,
    session,
    turnId,
    {
      kind: 'compaction',
      id,
      status,
      ...(asString(data.reason) === 'manual' || asString(data.reason) === 'auto'
        ? { trigger: asString(data.reason) as 'manual' | 'auto' }
        : {}),
    },
    'completed',
  )
  session.compactionId = null
  if (status === 'failed') {
    const error = asStructuredError(data.error)
    if (error) host.opts.emit({ kind: 'error', threadId: session.id, message: error.message })
  }
}

export function handleRetry(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const error = asStructuredError(data.error)
  const attempt = asNumber(data.attempt) ?? 0
  const delay = asNumber(data.at)
  host.opts.emit({
    kind: 'error',
    threadId: session.id,
    message: error?.message ?? 'retrying',
    willRetry: true,
    retryAttempt: attempt,
    ...(delay !== null && delay > Date.now() ? { retryInMs: delay - Date.now() } : {}),
  })
  if (session.turnId) {
    emitItem(
      host.opts,
      session,
      session.turnId,
      {
        kind: 'retry',
        id: `oc:retry:${session.turnId}:${attempt}`,
        attempts: [{ attempt, message: error?.message ?? 'retrying' }],
      },
      'started',
    )
  }
}

export function handleUsage(host: MapperHost, session: LiveSession, tokens: OpencodeTokenUsage): void {
  const usage = usageFrom(tokens, host.opts.contextWindowOf(session.model), session.sessionTokens)
  session.lastUsage = usage
  host.opts.emit({
    kind: 'usage.updated',
    threadId: session.id,
    ...(session.turnId ? { turnId: session.turnId } : {}),
    usage,
  })
}

export function handleSessionUsage(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const tokens = asTokenUsage(data.tokens)
  if (!tokens) return
  const total = tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
  session.sessionTokens = total
  if (!session.lastUsage) return
  const usage: Usage = { ...session.lastUsage, sessionTokens: total }
  session.lastUsage = usage
  host.opts.emit({
    kind: 'usage.updated',
    threadId: session.id,
    ...(session.turnId ? { turnId: session.turnId } : {}),
    usage,
  })
}
