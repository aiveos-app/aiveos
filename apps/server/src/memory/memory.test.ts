import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AgentEvent, MemorySignal } from '@aiveos/protocol'
import { type Config, loadConfig } from '../config.js'
import { createHub } from '../distributed/hubApp.js'
import type { AgentProvider } from '../providers/types.js'
import { registerRunnerMemory } from '../routes/memory.js'
import type { MemoryClient } from './client.js'
import { MemoryCollector } from './collector.js'
import { MemoryOutbox } from './outbox.js'
import { itemSignal } from './signal.js'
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
      { ...signal, item: 'message-final', kind: 'correction', summary: '编译产物保存在 dist', cwd: 'c:\\repo\\folder' },
      {
        ...signal,
        item: 'cmd-final',
        kind: 'test_result',
        summary: 'go test returned exit code 0',
        exitCode: 0,
        cwd: 'c:\\repo\\folder',
      },
    ])
    expect(itemSignal({ id: 'x', kind: 'message', role: 'user', text: 'Decision: password=private' })).toBeUndefined()
    expect(
      itemSignal({ id: 'x', kind: 'command', command: 'go test; pwd', status: 'done', output: '', exitCode: 0 }),
    ).toBeUndefined()
    await collector.close()
  })

  test('retries across a restart and acknowledges one durable duplicate', async () => {
    const file = path.join(directory(), 'signals.json')
    const first = new MemoryOutbox(file, async () => 'retry', vi.fn())
    expect(await first.enqueue([signal, signal])).toBe(1)
    await first.close()
    expect(JSON.parse(await readFile(file, 'utf8'))).toHaveLength(1)
    const delivery = vi.fn(async () => 'accepted' as const)
    const second = new MemoryOutbox(file, delivery, vi.fn())
    await vi.waitFor(() => expect(delivery).toHaveBeenCalledTimes(1))
    await second.close()
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([])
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
