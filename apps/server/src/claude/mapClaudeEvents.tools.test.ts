/**
 * Tests for Claude event mapping utilities, tool lifecycle cards, snapshots,
 * and API failure visibility.
 *
 * Turn lifecycle and text/reasoning streaming tests live in
 * `mapClaudeEvents.test.ts`.
 */
import { describe, expect, it } from 'vitest'
import type { AgentEvent, AgentItem } from '@aiveos/protocol'
import { ClaudeEventMapper } from './mapClaudeEvents.js'
import {
  fileChangesFromInput,
  mapResultUsage,
  mapTaskStatus,
  mapToolItem,
  parseExitCode,
  parseMcpName,
  planFromTodos,
  renderStructuredPatch,
  toolDisplayTitle,
  toolResultText,
} from './mapUtils.js'

const THREAD = '2fef8d47-5acc-4528-b133-d25aeb7730ee'
const MSG_ID = '71598507-93dd-461c-b8da-cef01aeedf9d'

// ------------------------------------------------------------- harness

function collector() {
  const events: AgentEvent[] = []
  return { events, emit: (e: AgentEvent) => events.push(e) }
}

/** Deterministic ids so turn/item ids are assertable. */
function counter() {
  let n = 0
  return () => `id${++n}`
}

function mapper() {
  const { events, emit } = collector()
  return { m: new ClaudeEventMapper({ threadId: THREAD, emit, newId: counter() }), events }
}

const started = (e: AgentEvent) => e.kind === 'item.started'
const completed = (e: AgentEvent) => e.kind === 'item.completed'

// -------------------------------------------------------- pure primitives

describe('parseExitCode', () => {
  it('reads the exit code out of the failure text', () => {
    // A failing Bash tool_result is the literal string below; the structured
    // result is "Error: Exit code 3".
    expect(parseExitCode('Exit code 3')).toBe(3)
    expect(parseExitCode('Error: Exit code 3')).toBe(3)
    expect(parseExitCode('some output\nExit code 137')).toBe(137)
  })

  it('returns null rather than guessing when there is no exit code', () => {
    // Success carries none, so callers must not treat null as 0.
    expect(parseExitCode('total 640\ndrwxr-xr-x 1 Administrator')).toBeNull()
    expect(parseExitCode('')).toBeNull()
  })
})

describe('mapResultUsage', () => {
  it('reads the nested thinking-token tally from a captured result frame', () => {
    const usage = mapResultUsage({
      input_tokens: 21810,
      cache_read_input_tokens: 0,
      output_tokens: 24,
      output_tokens_details: { thinking_tokens: 0 },
    })
    expect(usage).toEqual({
      promptTokens: 21810,
      cachedTokens: 0,
      outputTokens: 24,
      reasoningOutputTokens: 0,
    })
  })

  it('counts the cached and cache-write parts into the prompt, not into the output', () => {
    // The real numbers from the probe: a second turn of a 30k session reports
    // 218 new input tokens against 29 952 read from cache. `input + output`
    // would be 220 — the count that used to be reported and that says nothing
    // about a 30k context.
    const usage = mapResultUsage({
      input_tokens: 218,
      cache_read_input_tokens: 29952,
      cache_creation_input_tokens: 0,
      output_tokens: 2,
      output_tokens_details: { thinking_tokens: 12 },
    })
    expect(usage.promptTokens).toBe(30170)
    expect(usage.cachedTokens).toBe(29952)
    expect(usage.outputTokens).toBe(2)
    expect(usage.reasoningOutputTokens).toBe(12)
    // No cumulative figure exists on this backend, and inventing one (from the
    // turns this process happened to see) is exactly what must not happen.
    expect(usage.sessionTokens).toBeUndefined()
  })

  it('takes the widest context window across models, keeping subagents out of it', () => {
    const usage = mapResultUsage(
      { input_tokens: 1, output_tokens: 1 },
      { 'claude-opus-5-5': { contextWindow: 200_000 }, 'claude-haiku-5-5': { contextWindow: 20_000 } },
    )
    expect(usage.contextWindow).toBe(200_000)
  })

  it('omits the window when no model reports one', () => {
    expect(mapResultUsage({ input_tokens: 1, output_tokens: 1 }, {}).contextWindow).toBeUndefined()
    expect(mapResultUsage({ input_tokens: 1, output_tokens: 1 }).contextWindow).toBeUndefined()
  })
})

describe('mapTaskStatus', () => {
  it('maps subagent terminal states onto item statuses', () => {
    expect(mapTaskStatus('completed')).toBe('done')
    expect(mapTaskStatus('failed')).toBe('failed')
    expect(mapTaskStatus('killed')).toBe('declined')
    expect(mapTaskStatus(undefined)).toBe('running')
  })
})

describe('parseMcpName', () => {
  it('splits an mcp tool name into server and tool', () => {
    expect(parseMcpName('mcp__playwright__browser_click')).toEqual({
      server: 'playwright',
      tool: 'browser_click',
    })
  })

  it('ignores non-mcp names and tolerates a missing separator', () => {
    expect(parseMcpName('Bash')).toBeNull()
    expect(parseMcpName('mcp__lonely')).toEqual({ server: 'lonely', tool: '' })
  })
})

describe('toolResultText', () => {
  it('handles the string, block-array and absent shapes', () => {
    expect(toolResultText('Exit code 3')).toBe('Exit code 3')
    expect(
      toolResultText([
        { type: 'text', text: 'a' },
        { type: 'text', text: 'b' },
      ]),
    ).toBe('a\nb')
    expect(toolResultText(undefined)).toBe('')
  })
})

// ---------------------------------------------------------- tool -> item

describe('mapToolItem', () => {
  it('maps Bash onto a command card carrying the command and cwd', () => {
    const item = mapToolItem({
      toolUseId: 'call_1',
      name: 'Bash',
      input: { command: 'ls -la', description: 'List files' },
      status: 'running',
    })
    expect(item).toEqual({
      kind: 'command',
      id: 'claude:tool:call_1',
      command: 'ls -la',
      cwd: null,
      status: 'running',
      output: '',
      exitCode: null,
      durationMs: null,
    })
  })

  it('maps Edit onto a fileChange with a diff synthesized from the input', () => {
    const item = mapToolItem({
      toolUseId: 'call_2',
      name: 'Edit',
      input: {
        file_path: 'C:\\work\\capture-demo.txt',
        old_string: 'hello world',
        new_string: 'goodbye world',
      },
      status: 'running',
    })
    expect(item.kind).toBe('fileChange')
    if (item.kind !== 'fileChange') throw new Error('unreachable')
    expect(item.changes).toHaveLength(1)
    expect(item.changes[0].path).toBe('C:\\work\\capture-demo.txt')
    expect(item.changes[0].kind).toBe('update')
    expect(item.changes[0].diff).toContain('-hello world')
    expect(item.changes[0].diff).toContain('+goodbye world')
  })

  it('maps TodoWrite onto a plan card and derives the structured plan', () => {
    const input = {
      todos: [
        { content: 'Mix dough', status: 'completed', activeForm: 'Mixing dough' },
        { content: 'Knead', status: 'in_progress', activeForm: 'Kneading' },
        { content: 'Bake', status: 'pending', activeForm: 'Baking' },
      ],
    }
    const item = mapToolItem({ toolUseId: 'call_3', name: 'TodoWrite', input, status: 'running' })
    expect(item).toEqual({
      kind: 'plan',
      id: 'claude:tool:call_3',
      text: '[x] Mix dough\n[~] Knead\n[ ] Bake',
    })
    expect(planFromTodos(input)).toEqual([
      { step: 'Mix dough', status: 'completed' },
      { step: 'Knead', status: 'inProgress' },
      { step: 'Bake', status: 'pending' },
    ])
  })

  it('maps WebSearch and mcp tools onto their dedicated cards', () => {
    expect(mapToolItem({ toolUseId: 'c', name: 'WebSearch', input: { query: 'hi' }, status: 'done' })).toEqual({
      kind: 'webSearch',
      id: 'claude:tool:c',
      query: 'hi',
      status: 'done',
    })

    const mcp = mapToolItem({
      toolUseId: 'd',
      name: 'mcp__playwright__click',
      input: { selector: '#go' },
      status: 'running',
    })
    expect(mcp).toMatchObject({ kind: 'mcpTool', server: 'playwright', tool: 'click' })
  })

  it('falls back to the generic tool card, never to unknown', () => {
    // A new tool with no dedicated card must still render. `unknown` renders
    // as nothing at all, which reads to the user as a stalled turn.
    const item = mapToolItem({
      toolUseId: 'call_4',
      name: 'CronCreate',
      input: { cron: '0 9 * * *' },
      status: 'running',
    })
    expect(item.kind).toBe('tool')
    if (item.kind !== 'tool') throw new Error('unreachable')
    expect(item.name).toBe('CronCreate')
    expect(item.title).toBe('CronCreate')
    expect(item.input).toEqual({ cron: '0 9 * * *' })
  })

  it('badges both spellings of the subagent tool', () => {
    // `system:init` advertises `Task`, but the live frames call it `Agent`.
    for (const name of ['Task', 'Agent']) {
      const item = mapToolItem({
        toolUseId: 'call_5',
        name,
        input: { description: 'Count files', subagent_type: 'Explore' },
        status: 'running',
      })
      expect(item).toMatchObject({
        kind: 'tool',
        name,
        title: 'Count files',
        subagentType: 'Explore',
        childCount: 0,
      })
    }
  })
})

describe('toolDisplayTitle', () => {
  it('shortens long paths so the card header stays readable on a phone', () => {
    expect(toolDisplayTitle('Read', { file_path: 'C:\\Users\\me\\deep\\nested\\file.ts' })).toBe(
      '读取 …/nested/file.ts',
    )
    expect(toolDisplayTitle('Write', { file_path: 'a.txt' })).toBe('写入 a.txt')
  })

  it('uses only the first line of a multi-line command', () => {
    expect(toolDisplayTitle('Bash', { command: 'line one\nline two' })).toBe('line one')
  })
})

// ------------------------------------------------------------ diff sources

describe('renderStructuredPatch', () => {
  it('renders a captured Edit structuredPatch as a diff body', () => {
    const patch = [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-hello world', '+goodbye world'] }]
    expect(renderStructuredPatch(patch)).toBe('@@ -1,1 +1,1 @@\n-hello world\n+goodbye world')
  })

  it('returns empty for a Write, whose structuredPatch is an empty array', () => {
    // A captured Write result is {content, originalFile: null, structuredPatch: []}.
    // The body comes from the input instead — see fileChangesFromInput.
    expect(renderStructuredPatch([])).toBe('')
    expect(renderStructuredPatch(undefined)).toBe('')
  })
})

describe('fileChangesFromInput', () => {
  it('builds an all-added diff for a Write', () => {
    const changes = fileChangesFromInput('Write', { file_path: 'a.txt', content: 'one\ntwo' })
    expect(changes).toEqual([{ path: 'a.txt', kind: 'add', diff: '+one\n+two' }])
  })

  it('works for a replayed session, where no structuredPatch exists', () => {
    // Replay persists only prose ("has been updated successfully"), so the
    // input is the only thing that can still produce a real diff.
    const changes = fileChangesFromInput('Edit', {
      file_path: 'a.txt',
      old_string: 'alpha',
      new_string: 'beta',
    })
    expect(changes[0].diff).toContain('-alpha')
    expect(changes[0].diff).toContain('+beta')
  })

  it('returns nothing for tools that do not touch files', () => {
    expect(fileChangesFromInput('Bash', { command: 'ls' })).toEqual([])
  })
})

// -------------------------------------------------------------- tools

describe('ClaudeEventMapper — tools', () => {
  /** Drive a tool call through to its result the way the wire does. */
  function runTool(m: ClaudeEventMapper, toolUseId: string, name: string, input: unknown) {
    m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: MSG_ID } } })
    m.handle({
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: toolUseId, name, input: {} },
      },
    })
    m.handle({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { id: MSG_ID, content: [{ type: 'tool_use', id: toolUseId, name, input }] },
    })
  }

  it('opens the card at content_block_start and completes it with the output', () => {
    const { m, events } = mapper()
    m.beginTurn('list', 'cmd-1')
    runTool(m, 'call_1', 'Bash', { command: 'ls -la' })

    const opened = events.filter(started)
    expect(opened).toHaveLength(1)
    expect((opened[0] as any).item).toMatchObject({ kind: 'command', id: 'claude:tool:call_1' })

    // Captured success shape: structured stdout/stderr, is_error absent.
    m.handle({
      type: 'user',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'total 640' }] },
      tool_use_result: {
        stdout: 'total 640',
        stderr: '',
        interrupted: false,
        isImage: false,
        noOutputExpected: false,
      },
    })

    const done = events.filter(completed).filter((e: any) => e.item.kind === 'command')
    expect(done).toHaveLength(1)
    expect((done[0] as any).item).toMatchObject({
      status: 'done',
      output: 'total 640',
      // No exit code exists in a success payload, so 0 is inferred.
      exitCode: 0,
    })
  })

  it('parses the exit code out of a failed command', () => {
    const { m, events } = mapper()
    m.beginTurn('fail', 'cmd-1')
    runTool(m, 'call_2', 'Bash', { command: 'exit 3' })
    m.handle({
      type: 'user',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_result', tool_use_id: 'call_2', is_error: true, content: 'Exit code 3' }] },
      tool_use_result: 'Error: Exit code 3',
    })

    const done = events.filter(completed).filter((e: any) => e.item.kind === 'command')
    expect((done[0] as any).item).toMatchObject({ status: 'failed', output: 'Exit code 3', exitCode: 3 })
  })

  it('upgrades an Edit diff with the real structuredPatch when the frame has one', () => {
    const { m, events } = mapper()
    m.beginTurn('edit', 'cmd-1')
    runTool(m, 'call_3', 'Edit', {
      file_path: 'demo.txt',
      old_string: 'hello world',
      new_string: 'goodbye world',
    })
    m.handle({
      type: 'user',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_result', tool_use_id: 'call_3', content: 'updated successfully' }] },
      tool_use_result: {
        filePath: 'demo.txt',
        oldString: 'hello world',
        newString: 'goodbye world',
        originalFile: 'hello world\n',
        structuredPatch: [
          { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-hello world', '+goodbye world'] },
        ],
      },
    })

    const done = events.filter(completed).filter((e: any) => e.item.kind === 'fileChange')
    expect((done[0] as any).item.changes[0].diff).toBe('@@ -1,1 +1,1 @@\n-hello world\n+goodbye world')
  })

  it('keeps the synthesized diff when the result has no structuredPatch', () => {
    // This is the replayed-session case: prose only, no structured output.
    const { m, events } = mapper()
    m.beginTurn('edit', 'cmd-1')
    runTool(m, 'call_4', 'Write', { file_path: 'demo.txt', content: 'hello' })
    m.handle({
      type: 'user',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_result', tool_use_id: 'call_4', content: 'File created successfully' }] },
    })

    const done = events.filter(completed).filter((e: any) => e.item.kind === 'fileChange')
    expect((done[0] as any).item.changes[0].diff).toBe('+hello')
  })

  it('emits the structured plan alongside the TodoWrite card', () => {
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('plan', 'cmd-1')
    runTool(m, 'call_5', 'TodoWrite', {
      todos: [{ content: 'Bake', status: 'in_progress', activeForm: 'Baking' }],
    })
    expect(events).toContainEqual({
      kind: 'plan.updated',
      threadId: THREAD,
      turnId,
      plan: [{ step: 'Bake', status: 'inProgress' }],
    })
  })

  it('feeds the subagent child count from task_progress rather than counting', () => {
    const { m, events } = mapper()
    m.beginTurn('delegate', 'cmd-1')
    runTool(m, 'call_6', 'Agent', { description: 'Count files', subagent_type: 'Explore' })
    m.handle({
      type: 'system',
      subtype: 'task_progress',
      task_id: 'a651',
      tool_use_id: 'call_6',
      usage: { total_tokens: 13463, tool_uses: 1, duration_ms: 1252 },
      last_tool_name: 'Bash',
    })
    const updated = events.filter((e) => e.kind === 'item.updated').map((e: any) => e.item)
    expect(updated.at(-1)).toMatchObject({ kind: 'tool', childCount: 1 })
  })

  it('completes a subagent card with the status inside its structured result', () => {
    const { m, events } = mapper()
    m.beginTurn('delegate', 'cmd-1')
    runTool(m, 'call_7', 'Agent', { description: 'Count files', subagent_type: 'Explore' })
    m.handle({
      type: 'user',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_result', tool_use_id: 'call_7', content: '1. Number of files: 1' }] },
      tool_use_result: { status: 'completed', prompt: 'Count the files…' },
    })
    const done = events.filter(completed).filter((e: any) => e.item.kind === 'tool')
    expect((done[0] as any).item).toMatchObject({ status: 'done', output: '1. Number of files: 1' })
  })

  it('drops the noisy per-token system frames', () => {
    const { m, events } = mapper()
    m.beginTurn('a', 'cmd-1')
    const before = events.length
    // 618 of these arrived in a single captured turn.
    m.handle({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 1 })
    m.handle({ type: 'system', subtype: 'status', status: 'requesting' })
    m.handle({ type: 'command_lifecycle', state: 'queued', command_uuid: 'cmd-1' })
    expect(events.length).toBe(before)
  })
})

describe('ClaudeEventMapper — snapshots', () => {
  it('exposes the live items so a resumed session can replay them', () => {
    const { m } = mapper()
    const { turnId } = m.beginTurn('hi', 'cmd-1')
    m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: MSG_ID } } })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } },
    })
    m.handle({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })

    const items: AgentItem[] = m.items
    expect(items.map((i) => i.kind)).toEqual(['message', 'message'])
    expect(m.activeTurnId).toBe(turnId)
    expect(m.hasPendingWork).toBe(true)
  })
})

describe('API failure visibility', () => {
  it('accepts the actual SDK api_retry frame with snake_case fields', () => {
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('task', 'sdk-retry')
    m.handle({
      type: 'system',
      subtype: 'api_retry',
      uuid: 'sdk-retry-uuid',
      attempt: 3,
      max_retries: 10,
      retry_delay_ms: 2300,
      error_status: 503,
      error: 'server_error',
    })
    expect(events.at(-1)).toMatchObject({
      kind: 'error',
      willRetry: true,
      retryAttempt: 3,
      maxRetries: 10,
      retryInMs: 2300,
      message: 'HTTP 503 · server_error',
    })
    expect(m.itemsForTurn(turnId).find((i) => i.kind === 'retry')).toMatchObject({
      kind: 'retry',
      attempts: [{ attempt: 3, delayMs: 2300 }],
    })
  })
  it('reports retry details without ending the turn, then retains a synthetic error without deltas', () => {
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('task', 'failure-cmd')
    m.handle({
      type: 'system',
      subtype: 'api_error',
      error: { formatted: '503 unavailable' },
      retryAttempt: 2,
      maxRetries: 10,
      retryInMs: 1200,
    })
    expect(events.at(-1)).toMatchObject({
      kind: 'error',
      message: '503 unavailable',
      willRetry: true,
      retryAttempt: 2,
      maxRetries: 10,
      retryInMs: 1200,
    })
    expect(events.some((e) => e.kind === 'turn.completed')).toBe(false)
    m.handle({
      type: 'assistant',
      uuid: 'failure-uuid',
      isApiErrorMessage: true,
      message: { content: [{ type: 'text', text: 'API Error: 500 failed to validate API key' }] },
    })
    m.handle({ type: 'result', is_error: true, errors: ['API Error: 500 failed to validate API key'] })
    expect(m.itemsForTurn(turnId).filter((i) => i.kind === 'error')).toEqual([
      { kind: 'error', id: 'claude:error:failure-uuid', message: 'API Error: 500 failed to validate API key' },
    ])
    expect(events.find((e) => e.kind === 'turn.completed')).toMatchObject({
      status: 'failed',
      error: { message: 'API Error: 500 failed to validate API key' },
    })
  })
  it('renders crash failures without an assistant message', () => {
    const { m, events } = mapper()
    m.beginTurn('task', 'crash-cmd')
    m.finish('failed', 'process exited')
    m.finish('failed', 'process exited')
    expect(events.filter((e) => e.kind === 'item.completed' && e.item.kind === 'error')).toHaveLength(1)
    expect(events.filter((e) => e.kind === 'turn.completed')).toHaveLength(1)
  })

  it('clears streaming blocks on finish and ignores stale finish calls during the next turn', () => {
    const { m, events } = mapper()
    const first = m.beginTurn('one', 'cmd-1')
    m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg-1' } } })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial-1' } },
    })
    m.finish('completed', undefined, first.turnId)

    // Late content_block_stop for the closed turn must not emit anything.
    const countAfterFirst = events.length
    m.handle({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
    expect(events).toHaveLength(countAfterFirst)

    // A second turn starts streaming; a duplicate finish() for the first turn must not flush turn 2.
    const second = m.beginTurn('two', 'cmd-2')
    m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg-2' } } })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'live-2' } },
    })
    m.finish('failed', 'late drain', first.turnId)
    expect(m.activeTurnId).toBe(second.turnId)
    expect(events.filter((e) => e.kind === 'item.completed' && e.turnId === second.turnId)).toHaveLength(1)
  })

  it('removes a cancelled queued turn so it is never promoted when the active turn finishes', () => {
    const { m, events } = mapper()
    const first = m.beginTurn('first', 'cmd-1')
    const queued = m.beginTurn('queued', 'cmd-2')
    expect(queued.started).toBe(false)
    expect(m.cancelQueuedTurn(queued.turnId)).toBe(true)
    expect(m.cancelQueuedTurn(queued.turnId)).toBe(false)

    m.finish('completed', undefined, first.turnId)
    expect(m.activeTurnId).toBeNull()
    expect(m.hasPendingWork).toBe(false)
    expect(events.filter((e) => e.kind === 'turn.started').map((e) => e.turnId)).toEqual([first.turnId])
  })
})
