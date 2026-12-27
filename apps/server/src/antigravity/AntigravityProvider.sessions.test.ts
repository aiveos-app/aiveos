import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  AgentApp,
  PROTOCOL_VERSION,
  RequestError,
  type ClientConnection,
  type PromptResponse,
  type SessionConfigOption,
  type SessionUpdate,
} from '@agentclientprotocol/sdk'
import type { AgentEvent } from '@aiveos/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AntigravityProvider } from './AntigravityProvider.js'
import { nativeHistoryRevision } from './connection.js'
import { acpModelId } from './modelGateway.js'
import { AgyTurnJournal } from './turnJournal.js'

let cwd: string
let agent: AgentApp
let nextAgent: () => AgentApp
let provider: AntigravityProvider
let connection: ClientConnection
let events: AgentEvent[]
let apiKey: string
let launchKeys: (string | undefined)[]
let baseUrl: string
let models: string[]
let launchUnattended: boolean[]
let launchWorkerMode: boolean[]
const onTurnTiming = vi.fn()
const configOptions = [
  {
    type: 'select',
    category: 'model',
    id: 'model',
    name: 'Model',
    currentValue: 'gemini-a',
    options: [
      { value: 'gemini-a', name: 'Gemini A' },
      { value: 'gemini-b', name: 'Gemini B' },
    ],
  },
] satisfies SessionConfigOption[]

function mockAgent(canDelete = false, canResume = false, embeddedContext = false) {
  return new AgentApp().onRequest('initialize', () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentInfo: { name: 'Antigravity ACP Server', version: '1.5.16' },
    authMethods: [
      { id: 'gemini-api-key', name: 'Gemini API key' },
      { id: 'gateway', name: 'Gateway' },
    ],
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: {
        list: {},
        close: {},
        ...(canDelete ? { delete: {} } : {}),
        ...(canResume ? { resume: {} } : {}),
      },
      promptCapabilities: { image: true, embeddedContext },
    },
  }))
}

beforeEach(() => {
  apiKey = ''
  launchKeys = []
  baseUrl = ''
  models = []
  launchUnattended = []
  launchWorkerMode = []
  onTurnTiming.mockClear()
  cwd = mkdtempSync(path.join(os.tmpdir(), 'vibe-agy-acp-'))
  agent = mockAgent()
  nextAgent = () => agent
  provider = new AntigravityProvider({
    bin: 'agy',
    workspaceRoots: [cwd],
    stateDir: cwd,
    profile: () =>
      apiKey
        ? { apiKey, baseUrl, name: 'Gemini', id: 'gemini', updatedAt: 1, models, model: models[0] ?? '' }
        : undefined,
    historyRevision: (id) => nativeHistoryRevision(id, cwd),
    onTurnTiming,
    connect: async (client, _cwd, _bin, key, _url, _gateway, unattended, workerMode) => {
      launchKeys.push(key)
      launchUnattended.push(Boolean(unattended))
      launchWorkerMode.push(Boolean(workerMode))
      connection = client.connect(nextAgent())
      return connection
    },
  })
  events = []
  provider.subscribe((event) => events.push(structuredClone(event)))
})

afterEach(async () => {
  await provider.stop()
  rmSync(cwd, { recursive: true, force: true })
})

describe('Antigravity ACP session lifecycle and recovery', () => {
  it('serializes interrupted-turn recovery before starting ordinary workers', async () => {
    apiKey = 'test-key'
    models = ['gemini-4-neon-high']
    const journal = new AgyTurnJournal(path.join(cwd, 'antigravity-active-turns.json'))
    journal.mark('agy:interrupted')
    const sequence: string[] = []
    const modelOptions = [
      {
        ...configOptions[0],
        currentValue: acpModelId(models[0]),
        options: [{ name: models[0], value: acpModelId(models[0]) }],
      },
    ]
    nextAgent = () => {
      const recovery = !launchWorkerMode.at(-1)
      sequence.push(recovery ? 'recover' : 'worker')
      return mockAgent()
        .onRequest('authenticate', async ({ params }) => {
          if (recovery) {
            const gateway = params._meta?.gateway as { baseUrl: string; headers: Record<string, string> }
            const reply = await fetch(
              `${gateway.baseUrl}/v1beta/models/${acpModelId(models[0])}:streamGenerateContent`,
              {
                method: 'POST',
                headers: gateway.headers,
                body: '{}',
              },
            )
            expect(reply.status).toBe(400)
          }
          return {}
        })
        .onRequest('session/list', () => ({ sessions: [{ sessionId: 'interrupted', cwd }] }))
        .onRequest('session/load', () => ({ configOptions: modelOptions }))
        .onNotification('session/cancel', () => {
          sequence.push('cancel')
        })
        .onRequest('session/close', () => {
          sequence.push('close')
          return {}
        })
        .onRequest('session/prompt', () => {
          sequence.push('prompt')
          return { stopReason: 'end_turn' }
        })
    }
    await Promise.all([provider.resumeSession('agy:interrupted'), provider.getTranscript('agy:interrupted')])
    expect(launchWorkerMode).toEqual([false, true])
    expect(sequence.slice(0, 4)).toEqual(['recover', 'cancel', 'close', 'worker'])
    expect(new AgyTurnJournal(path.join(cwd, 'antigravity-active-turns.json')).pending()).toEqual([])
    expect(sequence).not.toContain('prompt')
    await provider.startTurn('agy:interrupted', [{ type: 'text', text: 'continue' }])
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    expect(sequence.at(-1)).toBe('prompt')
  })

  it('records active prompts and clears their recovery entry after an orderly stop', async () => {
    let complete: ((result: PromptResponse) => void) | undefined
    agent.onRequest('session/new', () => ({ sessionId: 'active' }))
    agent.onRequest(
      'session/prompt',
      () =>
        new Promise<PromptResponse>((resolve) => {
          complete = resolve
        }),
    )
    const close = vi.fn(() => ({}))
    agent.onRequest('session/close', close)
    agent.onNotification('session/cancel', () => complete?.({ stopReason: 'cancelled' }))
    const session = await provider.createSession({ cwd })
    await provider.startTurn(session.id, [{ type: 'text', text: 'work' }])
    await vi.waitFor(() => expect(complete).toBeDefined())
    const journal = path.join(cwd, 'antigravity-active-turns.json')
    expect(new AgyTurnJournal(journal).pending()).toEqual([session.id])
    await provider.stop()
    expect(close).toHaveBeenCalledTimes(1)
    expect(new AgyTurnJournal(journal).pending()).toEqual([])
    expect(events).toContainEqual(expect.objectContaining({ kind: 'turn.completed', status: 'interrupted' }))
  })

  it('discovers native permission modes and applies them across model and permission changes', async () => {
    const choices = ['default', 'accept-edits', 'plan', 'auto']
    const modesFor = (currentModeId: string) => ({
      modes: { currentModeId, availableModes: choices.map((id) => ({ id, name: id })) },
      configOptions: [
        ...configOptions,
        {
          id: 'mode',
          category: 'mode',
          type: 'select' as const,
          name: 'Mode',
          currentValue: currentModeId,
          options: choices.map((value) => ({ value, name: value })),
        },
      ] satisfies SessionConfigOption[],
    })
    const runs: { id: string; mode: string; unattended: boolean }[] = []
    let count = 0
    nextAgent = () => {
      const unattended = launchUnattended.at(-1) ?? false
      const selected = new Map<string, string>()
      return mockAgent()
        .onRequest('session/list', () => ({ sessions: [] }))
        .onRequest('session/new', () => {
          const id = `mode-${++count}`
          selected.set(id, 'default')
          return { sessionId: id, ...modesFor('default') }
        })
        .onRequest('session/close', ({ params }) => {
          selected.delete(params.sessionId)
          return {}
        })
        .onRequest('session/load', ({ params }) => {
          selected.set(params.sessionId, 'default')
          return modesFor('default')
        })
        .onRequest('session/set_config_option', ({ params }) => {
          expect(params.configId).toBe('mode')
          selected.set(params.sessionId, String(params.value))
          return modesFor(String(params.value))
        })
        .onRequest('session/prompt', ({ params }) => {
          runs.push({ id: params.sessionId, mode: selected.get(params.sessionId) ?? '', unattended })
          return { stopReason: 'end_turn' }
        })
    }
    expect((await provider.probe()).permissionModes).toEqual(['on-request', 'accept-edits', 'plan', 'auto', 'never'])
    const session = await provider.createSession({ cwd, approvalPolicy: 'plan' })
    expect(session.approvalPolicy).toBe('plan')
    const other = await provider.createSession({ cwd })
    const send = async (id: string, approvalPolicy: 'on-request' | 'accept-edits' | 'plan' | 'auto' | 'never') => {
      await provider.startTurn(id, [{ type: 'text', text: 'test mode' }], {
        approvalPolicy,
        sandbox: approvalPolicy === 'never' ? 'danger-full-access' : 'workspace-write',
      })
      await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    }
    await send(session.id, 'plan')
    await send(session.id, 'accept-edits')
    await send(session.id, 'auto')
    await send(session.id, 'never')
    await send(other.id, 'on-request')
    expect(runs.at(-1)).toEqual({ id: other.id.slice(4), mode: 'default', unattended: false })
    await provider.stop()
    expect((await provider.resumeSession(session.id))?.approvalPolicy).toBe('never')
    await send(session.id, 'never')
    await send(session.id, 'on-request')
    expect(
      runs.filter((run) => run.id === session.id.slice(4)).map(({ mode, unattended }) => [mode, unattended]),
    ).toEqual([
      ['plan', false],
      ['accept-edits', false],
      ['auto', false],
      ['default', true],
      ['default', true],
      ['default', false],
    ])
    expect((await provider.getSession(session.id))?.approvalPolicy).toBe('on-request')
    // Model discovery adds an attended process; resuming a 'never' session launches unattended directly.
    expect(launchUnattended).toEqual([false, false, true, true, false])
  })

  it('lists and resumes CLI history using the native id, scoped to allowed workspaces', async () => {
    agent.onRequest('session/list', ({ params }) =>
      params.cursor
        ? {
            sessions: [{ sessionId: 'older', title: 'Older chat', cwd }],
          }
        : {
            sessions: [
              { sessionId: 'outside', cwd: os.tmpdir() },
              { sessionId: 'multi', cwd, additionalDirectories: [os.tmpdir()] },
            ],
            nextCursor: 'page2',
          },
    )
    let loads = 0
    agent.onRequest('session/load', async ({ params, client }) => {
      expect(params).toMatchObject({ cwd, sessionId: 'older', mcpServers: [] })
      loads++
      const emit = (update: SessionUpdate) => client.notify('session/update', { sessionId: params.sessionId, update })
      await emit({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'CLI question' } })
      for (let i = 0; i < 75; i++) {
        await emit({ sessionUpdate: 'tool_call', toolCallId: `call${i}`, title: `Tool ${i}`, status: 'completed' })
      }
      await emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'First reply' } })
      return { configOptions }
    })
    agent.onRequest('session/prompt', async ({ client, params }) => {
      expect(params.sessionId).toBe('older')
      await client.notify('session/update', {
        sessionId: 'older',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Second reply' },
        },
      })
      return { stopReason: 'end_turn' }
    })
    expect((await provider.listSessions({ search: 'old' })).map((s) => s.id)).toEqual(['agy:older'])
    await expect(provider.getSession('agy:outside')).resolves.toBeNull()
    await expect(provider.getSession('agy:multi')).resolves.toBeNull()
    await expect(provider.getSession('codex-id')).resolves.toBeNull()
    const [summary, latest] = await Promise.all([
      provider.resumeSession('agy:older'),
      provider.getTranscript('agy:older', { targetItems: 60 }),
    ])
    expect(loads).toBe(1)
    expect(summary?.canDelete).toBe(false)
    expect(events.filter((e) => e.kind.startsWith('item.') || e.kind === 'delta')).toEqual([])
    expect(latest?.turns[0]?.items).toHaveLength(60)
    expect(latest?.turns[0]?.hasEarlierItems).toBe(true)
    await provider.startTurn('agy:older', [{ type: 'text', text: 'Continue' }])
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'turn.completed')).toBe(true))
    if (!latest?.nextCursor) throw new Error('missing older page')
    const older = await provider.getTranscript('agy:older', { targetItems: 60, cursor: latest.nextCursor })
    expect(older?.turns[0]?.items).toHaveLength(17)
    expect(older?.turns[0]?.items[0]).toMatchObject({ text: 'CLI question' })
    expect(older?.turns[0]?.id).toBe(latest.turns[0]?.id)
    expect(older?.hasMore).toBeUndefined()
    expect(loads).toBe(1)
    await expect(provider.deleteSession('agy:older')).rejects.toMatchObject({ statusCode: 501 })
  })

  it('replays newer native history when a user continues in the terminal between phone visits', async () => {
    let revision = 1
    let loads = 0
    agent.onRequest('session/list', () => ({
      sessions: [{ sessionId: 'shared', cwd, title: 'Terminal', updatedAt: new Date(revision * 1000).toISOString() }],
    }))
    agent.onRequest('session/close', () => ({}))
    agent.onRequest('session/load', async ({ client }) => {
      loads++
      for (let i = 1; i <= revision; i++) {
        for (const role of ['user_message_chunk', 'agent_message_chunk'] as const)
          await client.notify('session/update', {
            sessionId: 'shared',
            update: { sessionUpdate: role, content: { type: 'text', text: String(i) } },
          })
      }
      return {}
    })
    expect((await provider.getTranscript('agy:shared'))?.turns).toHaveLength(1)
    await provider.renameSession('agy:shared', 'Phone alias')
    revision++
    expect((await provider.listSessions())[0]?.title).toBe('Phone alias')
    await provider.resumeSession('agy:shared')
    expect((await provider.getTranscript('agy:shared'))?.turns).toHaveLength(2)
    expect(loads).toBe(2)
    expect(events.some((e) => e.kind.startsWith('item.'))).toBe(false)
  })

  it('refreshes persisted history even when ACP reports the same session revision', async () => {
    const dir = path.join(cwd, '.gemini', 'antigravity-cli', 'conversations')
    mkdirSync(dir, { recursive: true })
    const database = path.join(dir, 'shared.db')
    writeFileSync(database, 'initial')
    let nativeTurns = 1
    let loads = 0
    let finish: ((result: PromptResponse) => void) | undefined
    const list = vi.fn(() => ({
      sessions: [{ sessionId: 'shared', cwd, updatedAt: '2026-01-01T00:00:00Z' }],
    }))
    nextAgent = () => {
      const snapshot = nativeTurns
      return mockAgent()
        .onRequest('session/list', list)
        .onRequest('session/close', () => ({}))
        .onRequest('session/load', async ({ client }) => {
          loads++
          for (let i = 1; i <= snapshot; i++) {
            for (const sessionUpdate of ['user_message_chunk', 'agent_message_chunk'] as const)
              await client.notify('session/update', {
                sessionId: 'shared',
                update: { sessionUpdate, content: { type: 'text', text: String(i) } },
              })
          }
          return {}
        })
        .onRequest('session/prompt', () => new Promise<PromptResponse>((resolve) => (finish = resolve)))
    }
    expect((await provider.getTranscript('agy:shared'))?.turns).toHaveLength(1)
    const original = connection
    nativeTurns = 2
    writeFileSync(database, 'expanded history')
    // A reconnect can fetch the transcript directly without an open request.
    expect((await provider.getTranscript('agy:shared'))?.turns).toHaveLength(2)
    expect(original.signal.aborted).toBe(true)
    await provider.resumeSession('agy:shared')
    expect(loads).toBe(2)
    nativeTurns = 3
    writeFileSync(`${database}-wal`, 'latest external turn')
    await provider.refreshSession('agy:shared')
    expect((await provider.getTranscript('agy:shared'))?.turns).toHaveLength(3)
    expect(loads).toBe(3)
    expect(list).toHaveBeenCalledTimes(1)
    const running = connection
    await provider.startTurn('agy:shared', [{ type: 'text', text: 'continue working' }])
    await vi.waitFor(() => expect(finish).toBeDefined())
    writeFileSync(`${database}-wal`, 'new active turn writes')
    expect((await provider.getTranscript('agy:shared'))?.turns.at(-1)?.status).toBe('inProgress')
    expect(connection).toBe(running)
    expect(loads).toBe(3)
    finish?.({ stopReason: 'end_turn' })
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
  })

  it('reopens only a changed native revision without interrupting another active session', async () => {
    const saved = [{ user: 'old question', assistant: 'old answer' }]
    const now = vi.spyOn(Date, 'now')
    let clock = 10_000
    let revision = 1_000
    now.mockImplementation(() => clock)
    let loads = 0
    let finishOther: ((result: PromptResponse) => void) | undefined
    nextAgent = () => {
      const snapshot = saved.map((turn) => ({ ...turn }))
      return mockAgent()
        .onRequest('session/list', () => ({
          sessions: [{ sessionId: 'shared', cwd, updatedAt: new Date(revision).toISOString() }],
        }))
        .onRequest('session/new', () => ({ sessionId: 'other' }))
        .onRequest('session/close', () => ({}))
        .onRequest('session/load', async ({ params, client }) => {
          loads++
          for (const turn of snapshot) {
            for (const [sessionUpdate, text] of [
              ['user_message_chunk', turn.user],
              ['agent_message_chunk', turn.assistant],
            ] as const)
              await client.notify('session/update', {
                sessionId: params.sessionId,
                update: { sessionUpdate, content: { type: 'text', text } },
              })
          }
          return {}
        })
        .onRequest('session/prompt', () => new Promise<PromptResponse>((resolve) => (finishOther = resolve)))
    }
    try {
      const other = await provider.createSession({ cwd })
      const sharedConnection = connection
      const initial = await provider.getTranscript('agy:shared')
      const oldConnection = connection
      expect(initial?.turns).toHaveLength(1)
      expect(initial?.turns[0]?.items.at(-1)).toMatchObject({ text: 'old answer' })
      await provider.startTurn(other.id, [{ type: 'text', text: 'keep working' }])
      await vi.waitFor(() => expect(finishOther).toBeDefined())

      clock += 6_000
      await provider.refreshSession('agy:shared')
      await provider.resumeSession('agy:shared')
      expect(loads).toBe(1)
      expect(connection).toBe(oldConnection)
      expect(oldConnection.signal.aborted).toBe(false)

      saved.push({ user: 'new question', assistant: 'new answer' })
      revision += 1_000
      clock += 500
      await provider.refreshSession('agy:shared')
      const latest = await provider.getTranscript('agy:shared')
      expect(latest?.turns).toHaveLength(2)
      expect(latest?.turns.at(-1)?.items.at(-1)).toMatchObject({ text: 'new answer' })
      expect(loads).toBe(2)
      await vi.waitFor(() => expect(oldConnection.signal.aborted).toBe(true))
      expect(sharedConnection.signal.aborted).toBe(false)
      expect((await provider.getSession(other.id))?.status).toBe('working')

      saved.push({ user: 'third question', assistant: 'third answer' })
      revision += 1_000
      clock += 6_000
      await provider.refreshSession('agy:shared')
      expect((await provider.getTranscript('agy:shared'))?.turns.at(-1)?.items.at(-1)).toMatchObject({
        text: 'third answer',
      })
      expect(loads).toBe(3)
      finishOther?.({ stopReason: 'end_turn' })
      await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    } finally {
      now.mockRestore()
    }
  })

  it('keeps the old transcript owner until a stale worker acknowledges close', async () => {
    let revision = 1_000
    let failClose = true
    const load = vi.fn(() => ({}))
    nextAgent = () =>
      mockAgent()
        .onRequest('session/list', () => ({
          sessions: [{ sessionId: 'shared', cwd, updatedAt: new Date(revision).toISOString() }],
        }))
        .onRequest('session/load', load)
        .onRequest('session/close', () => {
          if (failClose) {
            failClose = false
            throw new RequestError(-32603, 'close failed')
          }
          return {}
        })
    await provider.getTranscript('agy:shared')
    const oldConnection = connection
    const launches = launchKeys.length
    revision += 1_000
    await expect(provider.refreshSession('agy:shared')).rejects.toThrow('close failed')
    expect(launchKeys).toHaveLength(launches)
    expect(oldConnection.signal.aborted).toBe(false)
    await provider.refreshSession('agy:shared')
    expect(oldConnection.signal.aborted).toBe(true)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('keeps a newly created empty session on its original process until it is persisted', async () => {
    const now = vi.spyOn(Date, 'now')
    let clock = 10_000
    now.mockImplementation(() => clock)
    const load = vi.fn(() => {
      throw new RequestError(-32002, 'not persisted')
    })
    agent.onRequest('session/new', () => ({ sessionId: 'empty' }))
    agent.onRequest('session/load', load)
    try {
      const session = await provider.createSession({ cwd })
      const original = connection
      clock += 6_000
      await expect(provider.refreshSession(session.id)).resolves.toMatchObject({ id: session.id })
      expect(connection).toBe(original)
      expect(load).not.toHaveBeenCalled()
    } finally {
      now.mockRestore()
    }
  })

  it('closes isolated ACP processes when sessions are pruned or deleted', async () => {
    nextAgent = () =>
      mockAgent(true)
        .onRequest('session/list', () => ({
          sessions: Array.from({ length: 7 }, (_, i) => ({ sessionId: String(i), cwd })),
        }))
        .onRequest('session/load', () => ({}))
        .onRequest('session/close', () => ({}))
        .onRequest('session/delete', () => ({}))
    let oldest: ClientConnection | undefined
    for (let i = 0; i < 7; i++) {
      await provider.getTranscript(`agy:${i}`)
      if (i === 0) oldest = connection
    }
    await vi.waitFor(() => expect(oldest?.signal.aborted).toBe(true))
    const deleted = connection
    await provider.deleteSession('agy:6')
    await vi.waitFor(() => expect(deleted.signal.aborted).toBe(true))
  })

  it('uses session/resume without full history replay on resumeSession and startTurn, and upgrades on getTranscript', async () => {
    const onTurnFirstEvent = vi.fn()
    const load = vi.fn(async ({ params, client }) => {
      await client.notify('session/update', {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'earlier question' } },
      })
      await client.notify('session/update', {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'earlier answer' } },
      })
      return { configOptions }
    })
    const resume = vi.fn(() => ({ configOptions }))
    const prompt = vi.fn(async ({ params, client }) => {
      await client.notify('session/update', {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fast reply' } },
      })
      return { stopReason: 'end_turn' as const }
    })
    agent = mockAgent(false, true, true)
      .onRequest('session/list', () => ({ sessions: [{ sessionId: 'long-ctx', cwd }] }))
      .onRequest('session/load', load)
      .onRequest('session/resume', resume)
      .onRequest('session/close', () => ({}))
      .onRequest('session/prompt', prompt)
    provider = new AntigravityProvider({
      bin: 'agy',
      workspaceRoots: [cwd],
      stateDir: cwd,
      historyRevision: (id) => nativeHistoryRevision(id, cwd),
      onTurnTiming,
      onTurnFirstEvent,
      connect: async (client, _cwd, _bin, _key, _url, _gateway, unattended) => {
        launchUnattended.push(Boolean(unattended))
        connection = client.connect(nextAgent())
        return connection
      },
    })

    // Cold resume + startTurn on a long-context session uses session/resume (zero session/load replay)
    // and launches directly in unattended mode when requested.
    await provider.resumeSession('agy:long-ctx', { approvalPolicy: 'never' })
    expect(resume).toHaveBeenCalledTimes(1)
    expect(load).not.toHaveBeenCalled()
    expect(launchUnattended).toEqual([false, true])

    const { turnId } = await provider.startTurn('agy:long-ctx', [{ type: 'text', text: 'follow up' }], {
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      lessonContext: 'Should not be injected on a resumed non-empty session',
    })
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    expect(load).not.toHaveBeenCalled()
    expect(resume).toHaveBeenCalledTimes(1)
    expect(launchUnattended).toEqual([false, true])
    expect(prompt).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        params: { sessionId: 'long-ctx', prompt: [{ type: 'text', text: 'follow up' }] },
      }),
    )
    expect(onTurnTiming).toHaveBeenLastCalledWith(
      expect.objectContaining({
        threadId: 'agy:long-ctx',
        turnId,
        reusedSession: true,
        switchedProcess: false,
      }),
    )
    expect(onTurnFirstEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        threadId: 'agy:long-ctx',
        turnId,
        eventType: 'agent_message_chunk',
        firstEventMs: expect.any(Number),
        totalSinceStartMs: expect.any(Number),
      }),
    )

    // Subsequent explicit getTranscript upgrades the resumed session via session/load.
    const transcript = await provider.getTranscript('agy:long-ctx')
    expect(load).toHaveBeenCalledTimes(1)
    expect(transcript?.turns[0]?.items[0]).toMatchObject({ text: 'earlier question' })
  })

  it('does not reload a warm session on startTurn after post-turn WAL or title writes', async () => {
    const dir = path.join(cwd, '.gemini', 'antigravity-cli', 'conversations')
    mkdirSync(dir, { recursive: true })
    const database = path.join(dir, 'warm.db')
    writeFileSync(database, 'v1')
    const load = vi.fn(() => ({ configOptions }))
    const resume = vi.fn(() => ({ configOptions }))
    agent = mockAgent(false, true)
      .onRequest('session/new', () => ({ sessionId: 'warm', configOptions }))
      .onRequest('session/load', load)
      .onRequest('session/resume', resume)
      .onRequest('session/close', () => ({}))
      .onRequest('session/prompt', () => ({ stopReason: 'end_turn' }))
    const session = await provider.createSession({ cwd })
    await provider.startTurn(session.id, [{ type: 'text', text: 'turn 1' }])
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    // Simulate AGY async WAL checkpoint after end_turn.
    writeFileSync(`${database}-wal`, 'async-checkpoint-after-end-turn')
    await provider.startTurn(session.id, [{ type: 'text', text: 'turn 2' }])
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    expect(load).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
    expect(onTurnTiming).toHaveBeenLastCalledWith(
      expect.objectContaining({
        threadId: session.id,
        reusedSession: true,
        switchedProcess: false,
      }),
    )
  })
})
