import type { AgentItem } from '@aiveos/protocol'
import {
  assistantMessage,
  emitItem,
  parseToolArgs,
  TOOL_INPUT_THROTTLE_MS,
  type LiveSession,
  type MapperHost,
} from './mapState.js'
import { toolItem } from './tools.js'
import type { OpencodeEventFrame, OpencodeToolContent, OpencodeToolState } from './types.js'
import { asRecord, asString, asStructuredError } from './types.js'

function toolId(data: Record<string, unknown>): string | null {
  return asString(data.id)
}

/**
 * The tool name is only carried by `input.started`/`called`; the result
 * events have just the id. Forgetting this turns every completed shell call
 * into a generic tool card instead of a command.
 */
function toolName(session: LiveSession, id: string, data: Record<string, unknown>): string {
  const name = asString(data.name)
  if (name) {
    session.toolNames.set(id, name)
    return name
  }
  return session.toolNames.get(id) ?? 'tool'
}

/**
 * The arguments are only carried by `tool.called` (and the streamed input);
 * `progress`/`success`/`failed` have just the id. Success used to overwrite
 * the cached input with `{}`, which is why every completed shell card lost
 * its command and every edit card showed empty parameters.
 */
function toolArgs(session: LiveSession, id: string, data: Record<string, unknown>): Record<string, unknown> {
  const fromEvent = parseToolArgs(data.input)
  if (fromEvent) {
    session.toolArgs.set(id, fromEvent)
    return fromEvent
  }
  return session.toolArgs.get(id) ?? {}
}

export function handleToolInputStart(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const message = assistantMessage(host, data)
  const id = toolId(data)
  if (!message || !id) return
  const name = toolName(session, id, data)
  session.toolNames.set(id, name)
  session.toolInput.set(id, '')
  session.toolArgs.delete(id)
  emitItem(
    host.opts,
    session,
    message.turnId,
    { kind: 'tool', id: `oc:tool:${id}`, name, title: name, status: 'running', input: '' },
    'started',
  )
}

export function handleToolInputDelta(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const message = assistantMessage(host, data)
  const id = toolId(data)
  if (!message || !id) return
  const name = toolName(session, id, data)
  const text = (session.toolInput.get(id) ?? '') + (asString(data.delta) ?? '')
  session.toolInput.set(id, text)
  const item: AgentItem = { kind: 'tool', id: `oc:tool:${id}`, name, title: name, status: 'running', input: text }
  if (session.turnId === message.turnId) session.items.set(item.id, item)
  const now = Date.now()
  const lastEmit = session.toolInputEmitAt.get(id) ?? 0
  if (now - lastEmit < TOOL_INPUT_THROTTLE_MS) return
  session.toolInputEmitAt.set(id, now)
  emitItem(host.opts, session, message.turnId, item, 'updated')
}

export function handleToolInputEnd(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const message = assistantMessage(host, data)
  const id = toolId(data)
  if (!message || !id) return
  const name = toolName(session, id, data)
  const text = asString(data.text) ?? session.toolInput.get(id) ?? ''
  session.toolInput.set(id, text)
  session.toolInputEmitAt.delete(id)
  const parsed = parseToolArgs(text)
  if (parsed) session.toolArgs.set(id, parsed)
  emitItem(
    host.opts,
    session,
    message.turnId,
    { kind: 'tool', id: `oc:tool:${id}`, name, title: name, status: 'running', input: text },
    'updated',
  )
}

export function handleToolCalled(
  host: MapperHost,
  session: LiveSession,
  data: Record<string, unknown>,
  frame: OpencodeEventFrame,
): void {
  const message = assistantMessage(host, data)
  const id = toolId(data)
  if (!message || !id) return
  session.toolInputEmitAt.delete(id)
  const name = toolName(session, id, data)
  const state: OpencodeToolState = {
    status: 'running',
    input: toolArgs(session, id, data),
    metadata: asRecord(data.metadata) ?? {},
  }
  emitItem(host.opts, session, message.turnId, toolItem(id, name, state, host.opts.cwdOf(session.id)), 'updated')
  void frame
}

export function handleToolProgress(host: MapperHost, session: LiveSession, data: Record<string, unknown>): void {
  const message = assistantMessage(host, data)
  const id = toolId(data)
  if (!message || !id) return
  const name = toolName(session, id, data)
  const input = toolArgs(session, id, data)
  const state: OpencodeToolState = {
    status: 'running',
    input,
    metadata: asRecord(data.metadata) ?? {},
  }
  emitItem(host.opts, session, message.turnId, toolItem(id, name, state, host.opts.cwdOf(session.id)), 'updated')
}

export function handleToolDone(
  host: MapperHost,
  session: LiveSession,
  data: Record<string, unknown>,
  outcome: 'success' | 'failed',
): void {
  const message = assistantMessage(host, data)
  const id = toolId(data)
  if (!message || !id) return
  const name = toolName(session, id, data)
  const input = toolArgs(session, id, data)
  const content = Array.isArray(data.content) ? (data.content as OpencodeToolContent[]) : []
  const error = asStructuredError(data.error)
  const state: OpencodeToolState =
    outcome === 'failed'
      ? {
          status: 'error',
          input,
          error: error ?? { type: 'tool', message: 'tool failed' },
          content,
          metadata: asRecord(data.metadata) ?? {},
        }
      : { status: 'completed', input, content, metadata: asRecord(data.metadata) ?? {} }
  emitItem(host.opts, session, message.turnId, toolItem(id, name, state, host.opts.cwdOf(session.id)), 'completed')
}
