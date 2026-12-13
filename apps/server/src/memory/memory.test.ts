import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AgentEvent, AgentItem, MemorySignal } from '@aiveos/protocol'
import { type Config, loadConfig } from '../config.js'
import { createHub } from '../distributed/hubApp.js'
import type { AgentProvider } from '../providers/types.js'
import { registerRunnerMemory } from '../routes/memory.js'
import type { MemoryClient } from './client.js'
import { MemoryCollector } from './collector.js'
import { MemoryOutbox } from './outbox.js'
import { itemSignals, validateSignal } from './signal.js'
import { openSkillAction, runSkillAction, signSkillAction, type SkillInstallAction } from './skillInstall.js'
import { workspacePath } from './scope.js'
import { memoryPackOptions } from './pack.js'

const temp: string[] = []
const directory = () => {
  const result = mkdtempSync(path.join(os.tmpdir(), 'aiveos-memory-test-'))
  temp.push(result)
  return result
}
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const signal: MemorySignal = {
  provider: 'codex',
  session: 'session-a',
  turn: 'turn-a',
  item: 'item-a',
  cwd: '/project/a',
  kind: 'decision',
  summary: 'Build artifacts live under dist.',
}

describe('AiveMemory integration', () => {
  test('managed runtime pack uses a configured local binary and stable state path', () => {
    const state = directory()
    expect(memoryPackOptions(state, {})).toBeUndefined()
    const env = { AIVEOS_MEMORY_BIN: process.execPath, AIVEOS_MEMORY_TOKEN: 't'.repeat(48) }
    expect(memoryPackOptions(state, env)).toMatchObject({
      binary: process.execPath,
      listen: '127.0.0.1:24810',
      dataDir: path.join(state, 'memory-runtime'),
    })
    expect(() => memoryPackOptions(state, { ...env, AIVEOS_MEMORY_URL: 'https://example.com:24810' })).toThrow(
      'memory_pack_configuration_invalid',
    )
  })
  test('Hub runners remain visible while memory runtime health is unavailable', async () => {
    const stateDir = directory()
    vi.stubEnv('AIVEOS_MEMORY_BIN', '')
    vi.stubEnv('AIVEOS_MEMORY_URL', 'http://127.0.0.1:1')
    vi.stubEnv('AIVEOS_MEMORY_TOKEN', 't'.repeat(48))
    vi.stubEnv('AIVEOS_STATE_DIR', stateDir)
    const config = loadConfig({ logLevel: 'silent', authDisabled: true, webDist: path.join(stateDir, 'no-assets') })
    const app = await createHub(config, [{ id: 'runner-a', name: 'Runner A', tokenHash: 'e'.repeat(64) }], 'runner-a')
    try {
      expect((await app.inject('/api/memory/status')).statusCode).toBe(503)
      const response = await app.inject('/api/runners')
      expect(response.statusCode).toBe(200)
      expect(response.json()).toMatchObject({ default: 'runner-a', data: [{ id: 'runner-a' }] })
    } finally {
      await app.close()
      vi.unstubAllEnvs()
    }
  })
  test('retains final authorized signals and suppresses unrelated transcript data', async () => {
    let emit: (event: AgentEvent) => void = () => undefined
    const provider = {
      id: 'codex',
      subscribe(fn: typeof emit) {
        emit = fn
        return () => undefined
      },
      getSession: async () => ({ cwd: 'C:/repo/folder/' }),
    } as unknown as AgentProvider
    const queue = vi.fn(async () => 1)
    const collector = new MemoryCollector([provider], queue, vi.fn())
    const turn = { turnId: 'turn-a', threadId: 'session-a' }
    emit({ ...turn, kind: 'delta', itemId: 'same', channel: 'reasoning', text: 'never persisted' })
    emit({
      ...turn,
      kind: 'item.completed',
      item: { id: 'same', kind: 'reasoning', summary: ['never persisted'], content: [] },
    })
    emit({
      ...turn,
      kind: 'item.completed',
      item: { id: 'message-final', kind: 'message', role: 'user', text: '更正：编译产物保存在 dist' },
    })
    emit({ ...turn, kind: 'turn.started' })
    emit({
      ...turn,
      kind: 'item.completed',
      item: {
        id: 'cmd-final',
        kind: 'command',
        command: 'go test ./...',
        status: 'done',
        output: 'raw tool output',
        exitCode: 0,
      },
    })
    emit({ ...turn, kind: 'turn.completed', status: 'completed' })
    await vi.waitFor(() => expect(queue).toHaveBeenCalledTimes(1))
    expect(queue).toHaveBeenCalledWith([
      {
        ...signal,
        item: 'message-final',
        kind: 'correction',
        summary: '编译产物保存在 dist',
        cwd: 'c:\\repo\\folder',
        environment: { os: process.platform },
        occurredAt: expect.any(Number),
      },
      {
        ...signal,
        item: 'cmd-final',
        kind: 'test_result',
        summary: 'go test returned exit code 0',
        exitCode: 0,
        cwd: 'c:\\repo\\folder',
        environment: { os: process.platform },
        occurredAt: expect.any(Number),
      },
      {
        ...signal,
        item: 'cmd-final',
        kind: 'tool_activity',
        summary: 'Shell command (go) was completed.',
        operation: { tool: 'shell', action: 'go.test', status: 'done' },
        cwd: 'c:\\repo\\folder',
        environment: { os: process.platform },
        occurredAt: expect.any(Number),
      },
      {
        ...signal,
        item: 'turn-status',
        kind: 'turn_status',
        summary: 'Turn completed.',
        cwd: 'c:\\repo\\folder',
        environment: { os: process.platform },
        occurredAt: expect.any(Number),
      },
    ])
    expect(itemSignals({ id: 'x', kind: 'message', role: 'user', text: 'Decision: password=private' })).toEqual([])
    expect(
      itemSignals({ id: 'x', kind: 'message', role: 'user', text: '{"client_secret": "should not be stored"}' }),
    ).toEqual([])
    expect(
      itemSignals({ id: 'x', kind: 'command', command: 'go test; pwd', status: 'done', output: '', exitCode: 0 }),
    ).toEqual([{ item: 'x', kind: 'tool_activity', summary: 'Shell command (go) was completed.' }])
    await collector.close()
  })

  test('captures ordinary conversation and tool activity consistently across live events and history pages', async () => {
    let emit: (event: AgentEvent) => void = () => undefined
    const startedAt = 1_760_000_000_000
    const completedAt = startedAt + 1_000
    const prompt: AgentItem = {
      id: 'prompt',
      kind: 'message',
      role: 'user',
      at: startedAt,
      text: 'Review the build configuration.\n<private>Private detail <private>Nested detail</private> Still private</private> Keep using Node.',
    }
    const commentary: AgentItem = {
      id: 'commentary',
      kind: 'message',
      role: 'assistant',
      phase: 'commentary',
      text: 'I will review the build configuration.',
    }
    const tool: AgentItem = {
      id: 'tool',
      kind: 'mcpTool',
      status: 'done',
      server: 'workspace',
      tool: 'read_file',
      args: { path: '/private/path' },
      result: 'raw tool output',
    }
    const reply: AgentItem = {
      id: 'reply',
      kind: 'message',
      role: 'assistant',
      text: 'The project uses the regular build command.\nSee https://example.com/private for details. <private>unclosed',
    }
    const session = { cwd: '/project/a' }
    const turn = { turnId: 'turn-a', threadId: 'session-a' }
    const provider = {
      id: 'opencode',
      subscribe(fn: typeof emit) {
        emit = fn
        return () => undefined
      },
      getSession: async () => session,
      getTranscript: async (_session: string, opts: { cursor?: string }) =>
        opts.cursor
          ? { session, turns: [{ id: turn.turnId, status: 'completed', items: [prompt, commentary, tool] }] }
          : {
              session,
              turns: [{ id: turn.turnId, status: 'completed', items: [reply], hasEarlierItems: true, completedAt }],
              hasMore: true,
              nextCursor: 'previous-page',
            },
    } as unknown as AgentProvider
    const queue = vi.fn(async (signals: MemorySignal[]) => signals.length)
    const collector = new MemoryCollector([provider], queue, vi.fn())
    emit({ ...turn, kind: 'item.started', item: prompt })
    emit({ ...turn, kind: 'turn.started' })
    await vi.waitFor(() => expect(queue).toHaveBeenCalledOnce())
    expect(queue.mock.calls[0][0]).toMatchObject([{ kind: 'user_prompt' }])
    for (const item of [commentary, tool, reply]) emit({ ...turn, kind: 'item.completed', item })
    emit({ ...turn, kind: 'turn.completed', status: 'completed', at: completedAt })
    await vi.waitFor(() => expect(queue).toHaveBeenCalledTimes(2))
    const captures = queue.mock.calls.flatMap(([signals]) => signals)
    expect(captures.map(({ kind, summary }) => ({ kind, summary }))).toEqual([
      { kind: 'user_prompt', summary: 'Review the build configuration. Keep using Node.' },
      { kind: 'tool_activity', summary: 'MCP tool was completed.' },
      { kind: 'assistant_reply', summary: 'The project uses the regular build command. See [redacted] for details.' },
      { kind: 'turn_status', summary: 'Turn completed.' },
    ])
    expect(await collector.import(provider, turn.threadId, session.cwd, 2)).toEqual({
      queued: 4,
      pages: 2,
      truncated: false,
    })
    const history = queue.mock.calls[2][0]
    expect(history.map(({ kind, summary }) => ({ kind, summary }))).toEqual(
      captures.map(({ kind, summary }) => ({ kind, summary })),
    )
    expect(history.map(({ occurredAt }) => occurredAt)).toEqual([startedAt, completedAt, undefined, completedAt])
    expect(history.every(({ historical, environment }) => historical && !environment)).toBe(true)
    await collector.close()
  })

  test('retries across a restart and acknowledges one durable duplicate', async () => {
    const file = path.join(directory(), 'signals.json')
    const first = new MemoryOutbox(file, async () => 'retry', vi.fn())
    expect(await first.enqueue([signal, signal])).toBe(1)
    await first.close()
    const queued = JSON.parse(await readFile(file, 'utf8'))
    expect(queued).toHaveLength(1)
    const { lastCapturedAt } = JSON.parse(await readFile(`${file}.health`, 'utf8'))
    expect(lastCapturedAt).toEqual(expect.any(Number))
    const delivery = vi.fn(async () => 'accepted' as const)
    const second = new MemoryOutbox(file, delivery, vi.fn())
    await vi.waitFor(() => expect(delivery).toHaveBeenCalledTimes(1))
    await second.close()
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([])
    expect(JSON.parse(await readFile(`${file}.health`, 'utf8'))).toMatchObject({
      lastCapturedAt,
      lastDeliveredAt: expect.any(Number),
    })
  })

  test('retries a completed turn when the local queue cannot initially save it', async () => {
    let emit: (event: AgentEvent) => void = () => undefined
    const provider = {
      id: 'codex',
      subscribe(listener: typeof emit) {
        emit = listener
        return () => undefined
      },
      getSession: async () => ({ cwd: '/project/a' }),
    } as unknown as AgentProvider
    const queue = vi.fn(async (signals: MemorySignal[]) => signals.length)
    queue.mockRejectedValueOnce(new Error('write unavailable'))
    const collector = new MemoryCollector([provider], queue, vi.fn())
    const turn = { turnId: 'turn-a', threadId: 'session-a' }
    try {
      emit({ ...turn, kind: 'turn.started' })
      emit({
        ...turn,
        kind: 'item.completed',
        item: { id: 'input', kind: 'message', role: 'user', text: 'Run the project checks.' },
      })
      emit({ ...turn, kind: 'turn.completed', status: 'completed' })
      await vi.waitFor(() => expect(queue).toHaveBeenCalledTimes(2), { timeout: 3_000 })
      const [before, after] = queue.mock.calls
      expect(before[0].map(({ kind }) => kind)).toEqual(['user_prompt', 'turn_status'])
      expect(after).toEqual(before)
    } finally {
      await collector.close()
    }
  })

  test('backs off a blocked turn while delivering others without overtaking that turn’s evidence', async () => {
    const file = path.join(directory(), 'signals.json')
    const terminal: MemorySignal = { ...signal, item: 'turn-status', kind: 'turn_status', summary: 'Turn completed.' }
    const independent = { ...signal, turn: 'turn-b' }
    const delivery = vi.fn<(input: MemorySignal) => Promise<'retry' | 'accepted'>>()
    delivery.mockResolvedValue('accepted').mockResolvedValueOnce('retry')
    const queue = new MemoryOutbox(file, delivery, vi.fn())
    try {
      await queue.enqueue([signal, terminal, independent])
      await vi.waitFor(() => expect(delivery.mock.calls.map(([value]) => value)).toEqual([signal, independent]))
      await vi.waitFor(() => expect(queue.status().queued).toBe(0), { timeout: 3_000 })
      expect(delivery.mock.calls.map(([value]) => value)).toEqual([signal, independent, signal, terminal])
    } finally {
      await queue.close()
    }
  })

  test('retains healthy entries and records loss from a malformed legacy entry', async () => {
    const file = path.join(directory(), 'signals.json')
    await writeFile(file, JSON.stringify([null, { signal, createdAt: Date.now() }]))
    const queue = new MemoryOutbox(file, async () => 'unbound', vi.fn())
    try {
      await vi.waitFor(() => expect(queue.status().droppedByReason).toMatchObject({ corrupt: 1, unbound: 1 }))
    } finally {
      await queue.close()
    }
    const restarted = new MemoryOutbox(file, async () => 'accepted', vi.fn())
    try {
      await vi.waitFor(() => expect(restarted.status().dropped).toBe(2))
    } finally {
      await restarted.close()
    }
  })

  test('Hub checks the current Runner credential and derives scope input', async () => {
    const token = crypto.randomBytes(32).toString('hex')
    const hash = crypto.createHash('sha256').update(token).digest('hex')
    const ingest = vi.fn(async () => 'accepted' as const)
    const app = Fastify()
    registerRunnerMemory(app, { ingest } as unknown as MemoryClient, (id) => (id === 'runner-a' ? hash : undefined))
    try {
      const base = { method: 'POST', url: '/runner/memory', payload: { ...signal, project_id: 'forged' } } as const
      expect(
        (await app.inject({ ...base, headers: { 'x-runner-id': 'runner-x', authorization: `Bearer ${token}` } }))
          .statusCode,
      ).toBe(401)
      expect(
        (await app.inject({ ...base, headers: { 'x-runner-id': 'runner-a', authorization: `Bearer ${token}` } }))
          .statusCode,
      ).toBe(200)
      expect(ingest).toHaveBeenCalledOnce()
      expect(ingest).toHaveBeenCalledWith('runner-a', signal)
    } finally {
      await app.close()
    }
  })

  test('signed Skills install under the project and reject overwriting local edits', async () => {
    const cwd = workspacePath(directory())
    assert.ok(cwd)
    const config = { workspaceRoots: [cwd] } as Config
    const request: SkillInstallAction = {
      action: 'install',
      provider: 'codex',
      cwd,
      skill: {
        id: 'skill-a',
        name: 'project-tests',
        version: 1,
        digest: 'a'.repeat(64),
        files: { 'SKILL.md': 'Example' },
      },
    }
    const key = 'f'.repeat(64)
    const envelope = signSkillAction(request, key)
    expect(openSkillAction(envelope, 'e'.repeat(64))).toBeUndefined()
    expect(openSkillAction({ ...envelope, action: { ...request, cwd: '/another' } }, key)).toBeUndefined()
    const authorized = openSkillAction(envelope, key)
    assert.ok(authorized)
    expect(runSkillAction(config, authorized)).toMatchObject({ installed: true, version: 1 })
    expect(runSkillAction(config, { ...request, action: 'status' })).toMatchObject({ installed: true, version: 1 })
    const destination = path.join(cwd, '.agents', 'skills', 'project-tests', 'SKILL.md')
    await writeFile(destination, 'user edit')
    expect(() => runSkillAction(config, { ...request, action: 'remove' })).toThrow('memory_skill_local_changes')
    expect(await readFile(destination, 'utf8')).toBe('user edit')
    await writeFile(destination, 'Example')
    expect(runSkillAction(config, { ...request, action: 'remove' })).toMatchObject({ installed: false })
  })
})

test('structured operations omit raw parameters, file paths and tool identities', () => {
  for (const [command, action] of [
    ['npm run lint -- --token=private', 'npm.run.lint'],
    ['npm install private-package', 'npm.install'],
    ['npm run build', 'npm.run.build'],
  ]) {
    const [event] = itemSignals({
      kind: 'command',
      id: 'x',
      status: 'done',
      command,
      exitCode: 0,
      output: 'private',
    })
    expect(event.operation?.action).toBe(action)
    expect(JSON.stringify(event)).not.toContain('private')
    const input = {
      ...event,
      provider: 'codex',
      session: 's',
      turn: 't',
      cwd: 'C:/repo',
    }
    expect(validateSignal(input)?.operation).toEqual(event.operation)
    expect(
      validateSignal({
        ...input,
        operation: { ...event.operation, action: 'npm run private' },
      }),
    ).toBeUndefined()
  }
  const [file] = itemSignals({
    kind: 'fileChange',
    id: 'f',
    status: 'done',
    changes: [{ kind: 'update', path: 'private/package.json', diff: 'private' }],
  })
  expect(file.operation?.action).toBe('manifest')
  expect(JSON.stringify(file)).not.toContain('private')
})
