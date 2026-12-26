import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import {
  AgentApp,
  PROTOCOL_VERSION,
  RequestError,
  type ClientConnection,
  type ContentBlock,
  type CreateElicitationRequest,
  type SessionConfigOption,
  type PromptResponse,
  type SessionUpdate,
  type RequestPermissionOutcome,
} from '@agentclientprotocol/sdk'
import type { AgentEvent, AgentInput } from '@aiveos/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AntigravityProvider } from './AntigravityProvider.js'
import { loadConfig } from '../config.js'
import { registry } from '../providers/registry.js'
import { registerSessionRoutes } from '../routes/sessions.js'
import { nativeApiKeyConnection, nativeHistoryRevision, type connectCli } from './connection.js'
import { acpModelId } from './modelGateway.js'
import { AgyTurnJournal } from './turnJournal.js'
import { ProviderDispatchRejectedError, UnknownApprovalError } from '../providers/types.js'

let cwd: string
let agent: AgentApp
let nextAgent: () => AgentApp
let provider: AntigravityProvider
let connection: ClientConnection
let events: AgentEvent[]
let apiKey: string
let nativeConnection: ReturnType<typeof nativeApiKeyConnection>
let launchKeys: (string | undefined)[]
let baseUrl: string
let models: string[]
let launchUrls: (string | undefined)[]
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
const questionRequest = {
  sessionId: 'question',
  toolCallId: 'ask',
  mode: 'form',
  message: 'The agent has 3 questions.',
  requestedSchema: {
    type: 'object',
    properties: {
      q1: {
        type: 'string',
        title: 'Which item?',
        oneOf: [
          { const: '1', title: '(Recommended) First option' },
          { const: '2', title: 'Second option' },
        ],
      },
      q1_other: { type: 'string', title: 'Other' },
      q2: {
        type: 'array',
        title: 'Which colors?',
        items: {
          anyOf: [
            { const: '1', title: 'Green' },
            { const: '2', title: 'Yellow' },
          ],
        },
      },
      q2_other: { type: 'string', title: 'Other' },
      q3: {
        type: 'string',
        title: 'Which name?',
        oneOf: [
          { const: '1', title: 'Red' },
          { const: '2', title: 'Blue' },
        ],
      },
      q3_other: { type: 'string', title: 'Other' },
    },
  },
} satisfies CreateElicitationRequest

function waitForQuestion() {
  return vi.waitFor(() => {
    const event = events.find((candidate) => candidate.kind === 'approval.requested')
    if (event?.approval.type !== 'userInput') throw new Error('Missing Antigravity question')
    return event.approval
  })
}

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
  nativeConnection = undefined
  launchKeys = []
  baseUrl = ''
  models = []
  launchUrls = []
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
    nativeConnection: () => nativeConnection,
    historyRevision: (id) => nativeHistoryRevision(id, cwd),
    onTurnTiming,
    connect: async (client, _cwd, _bin, key, url, _gateway, unattended, workerMode) => {
      launchKeys.push(key)
      launchUrls.push(url)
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

it('reports a missing CLI and allows session creation after AGY is installed while the Runner stays online', async () => {
  let installed: string | undefined
  agent
    .onRequest('session/list', () => ({ sessions: [] }))
    .onRequest('session/new', () => ({ sessionId: 'installed' }))
    .onRequest('session/close', () => ({}))
  const connect = vi.fn<typeof connectCli>(async (client) => client.connect(agent))
  provider = new AntigravityProvider({ bin: () => installed, workspaceRoots: [cwd], connect })
  registry.register(provider)
  const app = Fastify()
  registerSessionRoutes(app, loadConfig({ authDisabled: true, stateDir: cwd, workspaceRoots: [cwd] }))
  try {
    const missing = await app.inject('/api/providers')
    expect(missing.json().data).toContainEqual(
      expect.objectContaining({ id: 'antigravity', available: false, detail: expect.stringContaining('安装 agy') }),
    )
    const payload = { cwd, provider: 'antigravity' }
    const unavailable = await app.inject({ method: 'POST', url: '/api/sessions', payload })
    expect(unavailable.statusCode).toBe(503)
    expect(unavailable.json().message).toContain('安装 agy')
    expect(connect).not.toHaveBeenCalled()

    installed = path.join(cwd, 'agy')
    const refreshed = await app.inject('/api/providers?refresh=antigravity')
    expect(refreshed.json().data).toContainEqual(
      expect.objectContaining({ id: 'antigravity', available: true, authenticated: true }),
    )
    expect(connect.mock.calls[0]?.[2]).toBe(installed)
    const result = await app.inject({ method: 'POST', url: '/api/sessions', payload })
    expect(result.statusCode).toBe(201)
    expect(result.json()).toMatchObject({ id: 'agy:installed', provider: 'antigravity' })
  } finally {
    await app.close()
  }
})

it.each([true, false])(
  'sends first-turn Lessons only through negotiated ACP embedded context (%s)',
  async (embedded) => {
    const payloads: unknown[] = []
    agent = mockAgent(false, false, embedded)
      .onRequest('session/new', () => ({ sessionId: 'lessons' }))
      .onRequest('session/prompt', ({ params }) => {
        payloads.push(params.prompt)
        return { stopReason: 'end_turn' }
      })
    const lessonContext = 'Reference only. Apply the existing acceptance criteria when relevant.'
    const session = await provider.createSession({ cwd })
    expect(provider.supportsLessonContext).toBe(embedded)
    const launch = async (text: string) => {
      const { turnId } = await provider.startTurn(session.id, [{ type: 'text', text }], { lessonContext })
      await vi.waitFor(() =>
        expect(events.some((event) => event.kind === 'turn.completed' && event.turnId === turnId)).toBe(true),
      )
    }
    await launch('Begin the task')
    await launch('Continue the task')
    expect(payloads).toEqual([
      [
        { type: 'text', text: 'Begin the task' },
        ...(embedded
          ? [
              {
                type: 'resource',
                resource: { uri: 'aivememory://context/lessons', mimeType: 'text/plain', text: lessonContext },
              },
            ]
          : []),
      ],
      [{ type: 'text', text: 'Continue the task' }],
    ])
    expect(JSON.stringify(events)).not.toContain(lessonContext)
  },
)

describe('supplier catalogues larger than the ACP limit', () => {
  let prompts: { sessionId: string; model: string }[]
  let closed: string[]
  let failNextLoad: boolean
  let failNextClose: boolean
  beforeEach(() => {
    apiKey = 'test-key'
    models = Array.from({ length: 100 }, (_, i) => `supplier-${i}`)
    models[99] = 'gemini-4-neon-low'
    prompts = []
    closed = []
    failNextLoad = false
    failNextClose = false
    const history = new Map<string, string[]>()
    nextAgent = () => {
      let choices: { name: string; value: string }[] = []
      const selected = new Map<string, string>()
      const held = new Map<string, (response: PromptResponse) => void>()
      const controls = (id: string) => ({
        configOptions: [{ ...configOptions[0], options: choices, currentValue: selected.get(id) ?? choices[0].value }],
      })
      return mockAgent()
        .onRequest('authenticate', async ({ params }) => {
          const gateway = params._meta?.gateway as { baseUrl: string; headers: Record<string, string> }
          const response = await fetch(`${gateway.baseUrl}/v1beta/models`, { headers: gateway.headers })
          const catalog = (await response.json()) as { models: { name: string; displayName: string }[] }
          choices = catalog.models
            .slice(0, 32)
            .map((m) => ({ name: m.displayName, value: m.name.slice('models/'.length) }))
          expect(choices[0].name).toBe(models[0])
          return {}
        })
        .onRequest('session/new', () => {
          const id = String(history.size + 1)
          history.set(id, [])
          selected.set(id, choices[0].value)
          return { sessionId: id, ...controls(id) }
        })
        .onRequest('session/load', async ({ params: { sessionId }, client }) => {
          if (failNextLoad) {
            failNextLoad = false
            throw new RequestError(-32603, 'load failed')
          }
          for (const [index, text] of (history.get(sessionId) ?? []).entries())
            await client.notify('session/update', {
              sessionId,
              update: {
                sessionUpdate: 'user_message_chunk',
                messageId: `user-${index}`,
                content: { type: 'text', text },
              },
            })
          selected.set(sessionId, choices[0].value)
          return controls(sessionId)
        })
        .onRequest('session/close', ({ params: { sessionId } }) => {
          if (failNextClose) {
            failNextClose = false
            throw new RequestError(-32603, 'close failed')
          }
          selected.delete(sessionId)
          closed.push(sessionId)
          return {}
        })
        .onRequest('session/set_config_option', ({ params: { sessionId, value } }) => {
          expect(selected.has(sessionId)).toBe(true)
          expect(choices.some((m) => m.value === value)).toBe(true)
          selected.set(sessionId, String(value))
          return controls(sessionId)
        })
        .onRequest('session/prompt', ({ params: { sessionId, prompt } }) => {
          const model = choices.find((m) => m.value === selected.get(sessionId))
          if (!model || prompt[0]?.type !== 'text') throw new Error('wrong ACP session or prompt')
          const text = prompt[0].text
          history.get(sessionId)?.push(text)
          prompts.push({ sessionId, model: model.name })
          if (text === 'hold') return new Promise<PromptResponse>((resolve) => held.set(sessionId, resolve))
          return { stopReason: 'end_turn' }
        })
        .onNotification('session/cancel', ({ params: { sessionId } }) => {
          held.get(sessionId)?.({ stopReason: 'cancelled' })
        })
    }
  })

  it('selects entries 32, 33 and 100 and preserves the chat across a switch and restart', async () => {
    expect((await provider.listModels()).map((model) => model.id)).toEqual(models)
    expect(launchKeys).toHaveLength(0)
    const selections = [models[31], models[32], models[99], models[30]]
    const chats = await Promise.all(selections.map((model) => provider.createSession({ cwd, model })))
    const [a] = chats
    expect(chats.map((chat) => chat.model)).toEqual(selections)
    await Promise.all(chats.map((s) => provider.startTurn(s.id, [{ type: 'text', text: 'first' }])))
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    expect(prompts).toHaveLength(chats.length)
    for (const chat of chats) expect(prompts).toContainEqual({ sessionId: chat.id.slice(4), model: chat.model })
    const { turnId } = await provider.startTurn(a.id, [{ type: 'text', text: 'second' }], {
      model: 'gemini-4-neon',
      effort: 'low',
    })
    expect(onTurnTiming).toHaveBeenLastCalledWith({
      threadId: a.id,
      turnId,
      loadMs: expect.any(Number),
      configureMs: expect.any(Number),
      totalMs: expect.any(Number),
      reusedSession: true,
      switchedProcess: true,
    })
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    // Reuses the already-open shared client for group 3 (models[99]) instead of spawning a 4th process.
    expect(launchKeys).toHaveLength(3)
    expect(closed).toEqual([a.id.slice(4)])
    expect(prompts.at(-1)).toEqual({ sessionId: a.id.slice(4), model: models[99] })
    expect((await provider.getTranscript(a.id))?.turns).toHaveLength(2)
    await provider.stop()
    expect((await provider.resumeSession(a.id))?.model).toBe(models[99])
    expect((await provider.getTranscript(a.id))?.turns).toHaveLength(2)
    expect(launchKeys).toHaveLength(4)
  })

  it('recovers the previous selection after a failed switch and isolates simultaneous turns on different workers', async () => {
    const a = await provider.createSession({ cwd, model: models[31] })
    const group0 = connection
    const b = await provider.createSession({ cwd, model: models[32] })
    const group1 = connection
    failNextLoad = true
    await expect(provider.startTurn(a.id, [{ type: 'text', text: 'failed' }], { model: models[32] })).rejects.toThrow(
      'load failed',
    )
    expect(prompts).toEqual([])
    await provider.startTurn(a.id, [{ type: 'text', text: 'hold' }])
    // `a` reuses the existing group-0 shared worker rather than spawning an extra process.
    expect(group0.signal.aborted).toBe(false)
    const { turnId } = await provider.startTurn(b.id, [{ type: 'text', text: 'hold' }])
    await vi.waitFor(() => {
      expect(prompts).toHaveLength(2)
      expect(prompts).toContainEqual({ sessionId: a.id.slice(4), model: models[31] })
      expect(prompts).toContainEqual({ sessionId: b.id.slice(4), model: models[32] })
    })
    group0.close()
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({ kind: 'turn.completed', threadId: a.id, status: 'failed' }),
      ),
    )
    expect((await provider.getSession(b.id))?.status).toBe('working')
    expect(group1.signal.aborted).toBe(false)
    await provider.interrupt(b.id, turnId)
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({ kind: 'turn.completed', threadId: b.id, status: 'interrupted' }),
      ),
    )
  })

  it('retains the original owner when a cross-catalogue handoff cannot close its worker', async () => {
    const session = await provider.createSession({ cwd, model: models[31] })
    const original = connection
    const launches = launchKeys.length
    failNextClose = true
    await expect(
      provider.startTurn(session.id, [{ type: 'text', text: 'switch' }], { model: models[32] }),
    ).rejects.toThrow('close failed')
    expect(launchKeys).toHaveLength(launches)
    expect(original.signal.aborted).toBe(false)
    expect(prompts).toEqual([])
    await provider.startTurn(session.id, [{ type: 'text', text: 'continue' }])
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    expect(prompts).toEqual([{ sessionId: session.id.slice(4), model: models[31] }])
  })
})

describe('Antigravity ACP session lifecycle', () => {
  it('refreshes native models after two hours or on demand and keeps the last good catalogue on failure', async () => {
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const single = { ...configOptions[0], options: configOptions[0].options.slice(0, 1) }
    const effort = (value: string) => ({
      type: 'select' as const,
      id: 'effort',
      name: 'Thinking effort',
      currentValue: value,
      options: [{ value, name: value }],
    })
    const create = vi
      .fn()
      .mockReturnValueOnce({ sessionId: 'first', configOptions: [single, effort('low')] })
      .mockReturnValueOnce({ sessionId: 'second', configOptions: [single, effort('high')] })
      .mockReturnValueOnce({ sessionId: 'third', configOptions: [single] })
      .mockReturnValueOnce({ sessionId: 'empty', configOptions: [] })
      .mockRejectedValueOnce(new Error('offline'))
    agent.onRequest('session/new', create).onRequest('session/close', () => ({}))
    try {
      expect(await provider.listModels()).toMatchObject([{ id: 'gemini-a', efforts: ['low'] }])
      clock.mockReturnValue(start + 7_199_999)
      expect(await provider.listModels()).toMatchObject([{ efforts: ['low'] }])
      expect(create).toHaveBeenCalledOnce()
      clock.mockReturnValue(start + 7_200_000)
      expect(await provider.listModels()).toMatchObject([{ efforts: ['high'] }])
      const [updated, concurrent] = await Promise.all([
        provider.listModels(undefined, true),
        provider.listModels(undefined, true),
      ])
      expect(updated).toMatchObject([{ efforts: [] }])
      expect(concurrent).toEqual(updated)
      expect(create).toHaveBeenCalledTimes(3)
      await expect(provider.listModels(undefined, true)).rejects.toMatchObject({ statusCode: 502 })
      await expect(provider.listModels(undefined, true)).rejects.toMatchObject({ statusCode: 502 })
      expect(await provider.listModels('gemini-a')).toEqual(updated)
      expect(create).toHaveBeenCalledTimes(5)
    } finally {
      clock.mockRestore()
    }
  })

  it('discovers models and their thinking levels in one session and keeps the choices through a partial update', async () => {
    const effort = {
      type: 'select',
      category: 'model_config',
      id: 'effort',
      name: 'Thinking effort',
      currentValue: 'low',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
    } satisfies SessionConfigOption
    const modes = {
      type: 'select',
      category: 'mode',
      id: 'mode',
      name: 'Mode',
      currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }],
    } satisfies SessionConfigOption
    const choices = [...configOptions, effort, modes]
    const create = vi.fn(() => ({ sessionId: 'models', configOptions: choices }))
    const close = vi.fn(() => ({}))
    const configure = vi.fn(({ params }: { params: { configId: string; value: unknown } }) => ({
      configOptions:
        params.configId === 'model'
          ? [
              { ...configOptions[0], currentValue: String(params.value) },
              { ...effort, currentValue: 'medium', options: [{ value: 'medium', name: 'Medium' }] },
              modes,
            ]
          : [{ ...effort, currentValue: String(params.value) }],
    }))
    agent
      .onRequest('session/new', create)
      .onRequest('session/close', close)
      .onRequest('session/set_config_option', configure)
      .onRequest('session/prompt', () => ({ stopReason: 'end_turn' }))
    const [catalogue, concurrent] = await Promise.all([provider.listModels(), provider.listModels()])
    expect(catalogue).toEqual([
      { id: 'gemini-a', displayName: 'Gemini A', efforts: ['low', 'high'] },
      { id: 'gemini-b', displayName: 'Gemini B', efforts: ['medium'] },
    ])
    expect(concurrent).toEqual(catalogue)
    expect(await provider.listModels('gemini-b')).toEqual(catalogue)
    expect(create).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(configure).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ params: { sessionId: 'models', configId: 'model', value: 'gemini-b' } }),
    )
    await expect(provider.resolveDefaultModel(cwd)).resolves.toBe('gemini-a')
    const session = await provider.createSession({ cwd })
    await provider.startTurn(session.id, [{ type: 'text', text: 'apply effort' }], { effort: 'high' })
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    expect(configure).toHaveBeenCalledWith(
      expect.objectContaining({ params: { sessionId: 'models', configId: 'effort', value: 'high' } }),
    )
    expect((await provider.getSession(session.id))?.reasoningEffort).toBe('high')
    expect(await provider.listModels()).toEqual(catalogue)
  })

  it('discovers native models through a disposable ACP front with the Runner proxy', async () => {
    const newLiveSession = vi.fn(() => {
      throw new Error('The shared session worker is busy')
    })
    const liveAgent = mockAgent()
      .onRequest('session/list', () => ({ sessions: [] }))
      .onRequest('session/new', newLiveSession)
    const closeInspection = vi.fn(() => ({}))
    const inspectionAgent = mockAgent()
      .onRequest('session/new', () => ({ sessionId: 'catalogue', configOptions }))
      .onRequest('session/close', closeInspection)
    const clients: ClientConnection[] = []
    const proxy = { HTTPS_PROXY: 'http://127.0.0.1:7897' }
    const connect = vi.fn<typeof connectCli>(async (client) => {
      const opened = client.connect(clients.length ? inspectionAgent : liveAgent)
      clients.push(opened)
      return opened
    })
    provider = new AntigravityProvider({ bin: 'agy', workspaceRoots: [cwd], proxyEnv: () => proxy, connect })

    const [models, status] = await Promise.all([provider.listModels(), provider.probe()])
    expect(models.map(({ id }) => id)).toEqual(['gemini-a', 'gemini-b'])
    expect(status).toMatchObject({ available: true, authenticated: true })
    expect(newLiveSession).not.toHaveBeenCalled()
    expect(closeInspection).toHaveBeenCalledOnce()
    expect(connect.mock.calls.map((args) => args[8])).toEqual([proxy, proxy])
    expect(clients.map((client) => client.signal.aborted)).toEqual([false, true])
  })

  it('can retry a failed catalogue and look up a thinking level omitted by prefetch', async () => {
    const failed = mockAgent().onRequest('session/new', () => {
      throw new Error('Native model discovery failed')
    })
    const ready = mockAgent()
      .onRequest('session/new', () => ({ sessionId: 'catalogue', configOptions }))
      .onRequest('session/close', () => ({}))
      .onRequest('session/set_config_option', () => {
        throw new Error('Model temporarily unavailable')
      })
    const retry = mockAgent()
      .onRequest('session/new', () => ({ sessionId: 'catalogue', configOptions }))
      .onRequest('session/set_config_option', ({ params }) => ({
        configOptions: [
          { ...configOptions[0], currentValue: String(params.value) },
          {
            type: 'select',
            id: 'effort',
            name: 'Thinking effort',
            currentValue: 'high',
            options: [{ value: 'high', name: 'High' }],
          },
        ],
      }))
      .onRequest('session/close', () => ({}))
    const launches = [mockAgent(), failed, ready, retry]
    const clients: ClientConnection[] = []
    provider = new AntigravityProvider({
      bin: 'agy',
      workspaceRoots: [cwd],
      connect: async (client) => {
        const launch = launches[clients.length]
        if (!launch) throw new Error('Unexpected Antigravity process launch')
        const started = client.connect(launch)
        clients.push(started)
        return started
      },
    })

    await expect(provider.listModels()).rejects.toMatchObject({
      message: 'Antigravity CLI 无法取得模型列表，请重试。',
      statusCode: 502,
    })
    const catalogue = await provider.listModels()
    expect(catalogue.map(({ id, efforts }) => ({ id, efforts }))).toEqual([
      { id: 'gemini-a', efforts: [] },
      { id: 'gemini-b', efforts: undefined },
    ])
    await expect(provider.listModels('gemini-b')).resolves.toMatchObject([
      catalogue[0],
      { id: 'gemini-b', efforts: ['high'] },
    ])
    expect(clients.map((client) => client.signal.aborted)).toEqual([false, true, true, true])
  })

  it('recovers a managed dispatch and its steering from native replay without exposing handoff text', async () => {
    const submissions: ContentBlock[][] = []
    const finishers: ((response: PromptResponse) => void)[] = []
    let stream: (() => Promise<void>) | undefined
    agent = mockAgent(false, true, true)
      .onRequest('session/new', () => ({ sessionId: 'receipt' }))
      .onRequest('session/close', () => ({}))
      .onRequest('session/list', () => ({ sessions: [{ sessionId: 'receipt', cwd }] }))
      .onRequest('session/prompt', ({ params, client }) => {
        submissions.push(params.prompt)
        stream ??= () =>
          client.notify('session/update', {
            sessionId: params.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply' } },
          })
        return new Promise<PromptResponse>((resolve) => finishers.push(resolve))
      })
      .onRequest('session/load', async ({ params, client }) => {
        for (const prompt of submissions) {
          for (const block of prompt) {
            if (block.type === 'image') continue
            const content =
              block.type === 'resource' && 'text' in block.resource
                ? { type: 'text' as const, text: `\nContent of ${block.resource.uri}:\n${block.resource.text}\n` }
                : block
            await client.notify('session/update', {
              sessionId: params.sessionId,
              update: { sessionUpdate: 'user_message_chunk', content },
            })
          }
          await client.notify('session/update', {
            sessionId: params.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply' } },
          })
        }
        return {}
      })
    const { id } = await provider.createSession({ cwd })
    const dispatchId = 'managed-123'
    const accept = vi.fn()
    const text = 'User input'
    const handoff = 'Prior Claude conversation'
    const input: AgentInput[] = [
      { type: 'text', text },
      { type: 'image', url: 'data:image/png;base64,AQID' },
    ]
    const { turnId, nativeAccepted } = await provider.startTurn(id, input, {
      dispatchId,
      handoffContext: handoff,
      onDispatchAccepted: accept,
    })
    expect(nativeAccepted).toBe(false)
    await vi.waitFor(() => expect(submissions).toHaveLength(1))
    expect(accept).not.toHaveBeenCalled()
    await expect(provider.findDispatchedTurn(id, dispatchId)).resolves.toBeNull()
    expect(submissions[0][0]).toMatchObject({ type: 'resource', resource: { text: handoff } })
    await stream?.()
    await vi.waitFor(() => expect(accept).toHaveBeenCalledExactlyOnceWith(turnId))
    await provider.steer(id, turnId, [{ type: 'text', text: 'Follow-up input' }])
    await vi.waitFor(() => expect(finishers).toHaveLength(2))
    for (const finish of finishers) finish({ stopReason: 'end_turn' })
    await vi.waitFor(() => expect(provider.hasPendingTurnWork(id)).toBe(false))
    await expect(provider.findDispatchedTurn(id, dispatchId)).resolves.toEqual({ turnId })
    await provider.stop()
    const restored = await provider.getDispatchedTranscriptTurn(id, dispatchId, turnId, input)
    expect(restored).toMatchObject({ id: turnId, status: 'completed' })
    expect(restored?.items.filter((item) => item.kind === 'message' && item.role === 'user')).toEqual([
      expect.objectContaining({ text, images: [expect.stringMatching(/\.png$/)] }),
      expect.objectContaining({ text: 'Follow-up input' }),
    ])
    expect(JSON.stringify(restored)).not.toContain(handoff)
    await expect(provider.findDispatchedTurn(id, 'other-dispatch')).resolves.toBeNull()
  })

  it('rejects invalid managed turn options before any ACP prompt is sent', async () => {
    const prompt = vi.fn(() => ({ stopReason: 'end_turn' as const }))
    agent
      .onRequest('session/new', () => ({ sessionId: 'invalid', configOptions }))
      .onRequest('session/close', () => ({}))
      .onRequest('session/prompt', prompt)
    const { id } = await provider.createSession({ cwd })
    const accept = vi.fn()
    await expect(
      provider.startTurn(id, [{ type: 'text', text: 'unstarted' }], {
        dispatchId: 'invalid-model',
        model: 'unavailable',
        onDispatchAccepted: accept,
      }),
    ).rejects.toBeInstanceOf(ProviderDispatchRejectedError)
    expect(prompt).not.toHaveBeenCalled()
    expect(accept).not.toHaveBeenCalled()
  })

  it('reports a native invalid-prompt response as a definitive rejection', async () => {
    agent
      .onRequest('session/new', () => ({ sessionId: 'corrupt-image' }))
      .onRequest('session/close', () => ({}))
      .onRequest('session/prompt', () => {
        throw new RequestError(-32602, 'Invalid prompt: corrupt image')
      })
    const { id } = await provider.createSession({ cwd })
    const accept = vi.fn()
    const reject = vi.fn()
    await provider.startTurn(id, [{ type: 'image', url: 'data:image/png;base64,AQID' }], {
      dispatchId: 'native-invalid',
      onDispatchAccepted: accept,
      onDispatchRejected: reject,
    })
    await vi.waitFor(() => expect(reject).toHaveBeenCalledExactlyOnceWith('Invalid prompt: corrupt image'))
    expect(accept).not.toHaveBeenCalled()
    expect(new AgyTurnJournal(path.join(cwd, 'antigravity-active-turns.json')).pending()).toEqual([])
    await expect(provider.findDispatchedTurn(id, 'native-invalid')).resolves.toBeNull()
  })

  it('uses the legacy native model picker when AGY sends no model config option', async () => {
    const models = {
      currentModelId: 'gemini-a',
      availableModels: configOptions[0].options.map(({ value, name }) => ({ modelId: value, name })),
    }
    const select = vi.fn(() => ({}))
    agent
      .onRequest('session/new', () => ({ sessionId: 'legacy', models }))
      .onRequest('session/set_model', { parse: (value) => value }, select)
      .onRequest('session/prompt', () => ({ stopReason: 'end_turn' }))
    const session = await provider.createSession({ cwd, model: 'gemini-b' })
    expect((await provider.listModels()).map(({ id }) => id)).toEqual(['gemini-a', 'gemini-b'])
    expect(session.model).toBe('gemini-b')
    expect(select).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ params: { sessionId: 'legacy', modelId: 'gemini-b' } }),
    )
  })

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

  it('applies supplier defaults, accepts the old model/effort pair, and restores the selected full ID', async () => {
    apiKey = 'supplier-key'
    models = ['gateway-custom', 'gemini-4-neon-low']
    let ignoreSelection = false
    const prompt = vi.fn(() => ({ stopReason: 'end_turn' as const }))
    const responses = (selected: string) => ({
      configOptions: [
        {
          ...configOptions[0],
          currentValue: selected,
          options: models.map((id) => ({ value: acpModelId(id), name: id })),
        },
      ],
    })
    agent.onRequest('authenticate', ({ params }) => {
      expect(params.methodId).toBe('gateway')
      expect(JSON.stringify(params)).not.toContain(apiKey)
      return {}
    })
    agent.onRequest('session/new', () => ({ sessionId: 'managed', ...responses(acpModelId(models[1])) }))
    agent.onRequest('session/set_config_option', ({ params }) =>
      responses(ignoreSelection ? acpModelId(models[1]) : String(params.value)),
    )
    agent.onRequest('session/load', () => responses(acpModelId(models[1]).slice('gemini-'.length)))
    agent.onRequest('session/prompt', prompt)
    expect((await provider.listModels()).map((m) => m.id)).toEqual(models)
    const s = await provider.createSession({ cwd })
    expect(s.model).toBe(models[0])
    await provider.startTurn(s.id, [{ type: 'text', text: 'test' }], { model: 'gemini-4-neon', effort: 'low' })
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    expect((await provider.getSession(s.id))?.model).toBe(models[1])
    await provider.stop()
    expect((await provider.resumeSession(s.id))?.model).toBe(models[1])
    await provider.startTurn(s.id, [{ type: 'image', url: 'data:image/png;base64,AQID' }])
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    await expect(provider.createSession({ cwd, model: 'unconfigured' })).rejects.toMatchObject({ statusCode: 400 })
    ignoreSelection = true
    await expect(
      provider.startTurn(s.id, [{ type: 'text', text: 'verify selection' }], { model: models[0] }),
    ).rejects.toMatchObject({ statusCode: 502 })
    expect(prompt).toHaveBeenCalledTimes(2)
  })

  it('authenticates each managed connection before new or resumed sessions and restores CLI login on removal', async () => {
    let authenticatedLaunch = 0
    const methods: string[] = []
    agent.onRequest('authenticate', ({ params }) => {
      expect(params).toEqual({ methodId: 'gemini-api-key' })
      authenticatedLaunch = launchKeys.length
      methods.push(params.methodId)
      return {}
    })
    agent.onRequest('session/new', () => {
      expect(authenticatedLaunch).toBe(launchKeys.length)
      return { sessionId: 'one' }
    })
    agent.onRequest('session/load', ({ params }) => {
      expect(authenticatedLaunch).toBe(launchKeys.length)
      expect(params.sessionId).toBe('one')
      return {}
    })
    agent.onRequest('session/list', () => {
      if (authenticatedLaunch !== launchKeys.length) throw new RequestError(-32000, 'Authentication required')
      return { sessions: [] }
    })
    apiKey = 'first-key'
    baseUrl = 'https://gemini.example.test'
    const session = await provider.createSession({ cwd })
    await provider.stop()
    apiKey = 'next-key'
    baseUrl = 'https://other.example.test'
    await expect(provider.resumeSession(session.id)).resolves.toMatchObject({ id: session.id })
    await expect(provider.probe()).resolves.toMatchObject({ authenticated: true })
    await provider.stop()
    apiKey = ''
    baseUrl = ''
    await expect(provider.probe()).resolves.toMatchObject({ available: true, authenticated: false })
    expect(launchKeys).toEqual(['first-key', 'next-key', undefined])
    expect(launchUrls).toEqual(['https://gemini.example.test', 'https://other.example.test', undefined])
    expect(methods).toEqual(['gemini-api-key', 'gemini-api-key'])
  })

  it('distinguishes an agent requiring login from an unusable CLI', async () => {
    agent.onRequest('session/list', () => {
      throw new RequestError(-32000, 'Authentication required')
    })
    agent.onRequest('session/new', () => {
      throw new RequestError(-32000, 'Authentication required')
    })
    await expect(provider.probe()).resolves.toMatchObject({ available: true, authenticated: false, version: '1.5.16' })
    await expect(provider.createSession({ cwd })).rejects.toThrow('agy acp --login')
    const missing = new AntigravityProvider({ bin: path.join(cwd, 'missing-agy'), workspaceRoots: [cwd] })
    await expect(missing.probe()).resolves.toMatchObject({ available: false })
  })

  it('uses native Gemini dotenv credentials for history and prefers an active managed profile', async () => {
    const dir = path.join(cwd, '.gemini')
    mkdirSync(dir)
    writeFileSync(
      path.join(dir, '.env'),
      'GEMINI_API_KEY="native-key"\nGOOGLE_GEMINI_BASE_URL=https://native.example.test\n',
    )
    writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }),
    )
    nativeConnection = nativeApiKeyConnection(cwd, {})
    expect(nativeConnection).toEqual({ apiKey: 'native-key', baseUrl: 'https://native.example.test' })
    expect(nativeApiKeyConnection(cwd, { GEMINI_API_KEY: 'env-key' })?.apiKey).toBe('env-key')
    const authenticate = vi.fn(() => ({}))
    agent.onRequest('authenticate', authenticate)
    agent.onRequest('session/list', () => ({ sessions: [{ sessionId: 'native-history', cwd }] }))
    expect((await provider.listSessions()).map((session) => session.id)).toEqual(['agy:native-history'])
    expect(launchKeys).toEqual(['native-key'])
    expect(launchUrls).toEqual(['https://native.example.test'])
    expect(authenticate).toHaveBeenCalledTimes(1)
    await provider.stop()
    apiKey = 'managed-key'
    baseUrl = 'https://managed.example.test'
    await provider.listSessions()
    expect(launchKeys).toEqual(['native-key', 'managed-key'])
    expect(launchUrls).toEqual(['https://native.example.test', 'https://managed.example.test'])
    writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }),
    )
    expect(nativeApiKeyConnection(cwd, {})).toBeUndefined()
  })

  it('follows current agy settings when legacy Gemini credentials are present', async () => {
    const dir = path.join(cwd, '.gemini')
    const settingsDir = path.join(dir, 'antigravity-cli')
    mkdirSync(settingsDir, { recursive: true })
    writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }),
    )
    writeFileSync(
      path.join(dir, '.env'),
      'GEMINI_API_KEY=legacy-key\nGOOGLE_GEMINI_BASE_URL=https://legacy.example.test\n',
    )
    const settings = path.join(settingsDir, 'settings.json')
    writeFileSync(settings, '{}')
    expect(nativeApiKeyConnection(cwd, {})).toBeUndefined()
    expect(nativeApiKeyConnection(cwd, { GEMINI_API_KEY: 'env-key' })).toBeUndefined()

    writeFileSync(settings, '{"modelProvider":"gemini"}')
    expect(nativeApiKeyConnection(cwd, { GEMINI_API_KEY: 'env-key' })?.apiKey).toBe('env-key')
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

  it('creates a native session, sends model and images, and routes exactly the selected one-time approval', async () => {
    let outcome: RequestPermissionOutcome | undefined
    let appliedModel = ''
    agent.onRequest('session/new', ({ params }) => {
      expect(params.cwd).toBe(cwd)
      return { sessionId: 'phone', configOptions }
    })
    agent.onRequest('session/set_config_option', ({ params }) => {
      appliedModel = String(params.value)
      return { configOptions: configOptions.map((option) => ({ ...option, currentValue: appliedModel })) }
    })
    agent.onRequest('session/prompt', async ({ params, client }) => {
      expect(params.sessionId).toBe('phone')
      expect(params.prompt[1]).toEqual({ type: 'image', mimeType: 'image/png', data: 'AQID' })
      const notify = (update: SessionUpdate) => client.notify('session/update', { sessionId: params.sessionId, update })
      await notify({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hello' } })
      const approval = await client.request('session/request_permission', {
        sessionId: 'phone',
        toolCall: { toolCallId: 'cmd', kind: 'execute', title: 'Run test' },
        options: [
          { optionId: 'allow-this', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'deny-this', name: 'Deny', kind: 'reject_once' },
          { optionId: 'persist', name: 'Always allow', kind: 'allow_always' },
        ],
      })
      outcome = approval.outcome
      for (const text of ['works', '!'])
        await notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
      return { stopReason: 'end_turn' }
    })
    const session = await provider.createSession({ cwd })
    expect((await provider.listModels()).map((m) => m.id)).toEqual(['gemini-a', 'gemini-b'])
    const run = await provider.startTurn(
      session.id,
      [
        { type: 'text', text: 'hello' },
        { type: 'image', url: 'data:image/png;base64,AQID' },
      ],
      { model: 'gemini-b', sandbox: 'workspace-write', approvalPolicy: 'on-request' },
    )
    expect(appliedModel).toBe('gemini-b')
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'approval.requested')).toBe(true))
    const approval = events.find((e) => e.kind === 'approval.requested')?.approval
    if (!approval) throw new Error('missing approval')
    expect(approval.availableDecisions).toEqual(['accept', 'decline', 'cancel'])
    expect((await provider.resumeSession(session.id))?.status).toBe('waitingApproval')
    expect((await provider.getTranscript(session.id))?.turns[0]?.id).toBe(run.turnId)
    await expect(provider.answerApproval(approval.requestId, 'acceptForSession')).rejects.toThrow()
    await provider.answerApproval(approval.requestId, 'accept')
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'turn.completed')).toBe(true))
    expect(outcome).toEqual({ outcome: 'selected', optionId: 'allow-this' })
    const items = (await provider.getTranscript(session.id))?.turns[0]?.items ?? []
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ role: 'user', text: 'hello', images: [expect.stringMatching(/\.png$/)] })
    expect(items[1]).toMatchObject({ role: 'assistant', text: 'works!' })
    expect(events.filter((e) => e.kind === 'delta')).toHaveLength(2)
    expect((await provider.getSession(session.id))?.status).toBe('idle')
  })

  it('keeps an AGY elicitation in the active turn and delivers separate answers for every question', async () => {
    const receiveAnswer = vi.fn()
    agent.onRequest('session/new', () => ({ sessionId: questionRequest.sessionId }))
    agent.onRequest('session/prompt', async ({ client }) => {
      receiveAnswer(await client.request('elicitation/create', questionRequest))
      await client.notify('session/update', {
        sessionId: questionRequest.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Continuing.' } },
      })
      return { stopReason: 'end_turn' }
    })

    const { id } = await provider.createSession({ cwd })
    const { turnId } = await provider.startTurn(id, [{ type: 'text', text: 'Ask me to choose.' }])
    const approval = await waitForQuestion()
    expect(approval).toMatchObject({
      threadId: id,
      turnId,
      itemId: `${turnId}:tool:ask`,
      availableDecisions: ['accept', 'decline', 'cancel'],
      questions: [
        { question: 'Which item?', options: [{ label: '(Recommended) First option' }, { label: 'Second option' }] },
        { question: 'Which colors?', multiSelect: true, options: [{ label: 'Green' }, { label: 'Yellow' }] },
        { question: 'Which name?', options: [{ label: 'Red' }, { label: 'Blue' }] },
      ],
    })
    await expect(
      provider.steer(id, turnId, [{ type: 'image', url: 'data:image/png;base64,AQID' }]),
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('提问卡片') })
    await expect(provider.answerApproval(approval.requestId, 'accept', [['Second option']])).rejects.toThrow()
    expect(receiveAnswer).not.toHaveBeenCalled()
    expect(await provider.getSession(id)).toMatchObject({ status: 'waitingInput', needsAttention: true })

    await provider.answerApproval(approval.requestId, 'accept', [['Second option'], ['Green', 'Yellow'], ['Custom']])
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'turn.completed', turnId })))
    expect(receiveAnswer).toHaveBeenCalledExactlyOnceWith({
      action: 'accept',
      content: { q1: '2', q2: ['1', '2'], q3_other: 'Custom' },
    })
    expect(events).toContainEqual({ kind: 'approval.resolved', threadId: id, requestId: approval.requestId })
    expect((await provider.getTranscript(id))?.turns).toMatchObject([
      { id: turnId, status: 'completed', items: [{ role: 'user' }, { role: 'assistant', text: 'Continuing.' }] },
    ])
    expect(await provider.getSession(id)).toMatchObject({ status: 'idle', needsAttention: false })
  })

  it.each([
    ['decline', 'completed'],
    ['cancel', 'interrupted'],
    ['disconnect', 'failed'],
  ] as const)('clears an AGY question on %s', async (action, status) => {
    const receiveAnswer = vi.fn()
    const cancel = vi.fn()
    agent.onRequest('session/new', () => ({ sessionId: questionRequest.sessionId }))
    agent.onNotification('session/cancel', cancel)
    agent.onRequest('session/prompt', async ({ client }) => {
      const answer = await client.request('elicitation/create', questionRequest)
      receiveAnswer(answer)
      return { stopReason: cancel.mock.calls.length ? 'cancelled' : 'end_turn' }
    })

    const { id } = await provider.createSession({ cwd })
    const { turnId } = await provider.startTurn(id, [{ type: 'text', text: 'Ask me to choose.' }])
    const { requestId } = await waitForQuestion()
    if (action === 'disconnect') connection.close()
    else await provider.answerApproval(requestId, action)

    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ kind: 'turn.completed', turnId, status })),
    )
    expect(events).toContainEqual({ kind: 'approval.resolved', threadId: id, requestId })
    if (action !== 'disconnect') expect(receiveAnswer).toHaveBeenCalledExactlyOnceWith({ action })
    expect(cancel).toHaveBeenCalledTimes(action === 'cancel' ? 1 : 0)
    await expect(provider.answerApproval(requestId, 'accept')).rejects.toBeInstanceOf(UnknownApprovalError)
  })

  it('steers and cancels the same turn and releases a pending prompt when ACP exits', async () => {
    let finish: ((result: PromptResponse) => void) | undefined
    let requests = 0
    agent.onRequest('session/new', () => ({ sessionId: 'working' }))
    agent.onRequest('session/prompt', () => {
      if (++requests === 2) return { stopReason: 'end_turn' }
      return new Promise<PromptResponse>((resolve) => {
        finish = resolve
      })
    })
    agent.onNotification('session/cancel', () => {
      finish?.({ stopReason: 'cancelled' })
    })
    const { id } = await provider.createSession({ cwd })
    await expect(provider.startTurn(id, [], { approvalPolicy: 'never' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(provider.startTurn(id, [], { approvalPolicy: 'auto' })).rejects.toMatchObject({ statusCode: 400 })
    const { turnId } = await provider.startTurn(id, [{ type: 'text', text: 'start' }])
    await expect(provider.startTurn(id, [])).rejects.toThrow('正在运行')
    await provider.steer(id, turnId, [{ type: 'text', text: 'more' }])
    expect(events.filter((e) => e.kind === 'turn.started')).toHaveLength(1)
    await provider.interrupt(id, turnId)
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ kind: 'turn.completed', status: 'interrupted' })),
    )
    await provider.startTurn(id, [{ type: 'text', text: 'another' }])
    connection.close()
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ kind: 'turn.completed', status: 'failed' })),
    )
  })

  it('keeps the turn active when AGY completes earlier prompts during successive steers', async () => {
    const pending: ((response: PromptResponse) => void)[] = []
    const received: string[] = []
    const cancel = vi.fn(() => {
      for (const finish of pending) finish({ stopReason: 'cancelled' })
    })
    const close = vi.fn(() => ({}))
    agent.onRequest('session/new', () => ({ sessionId: 'steered' }))
    agent.onNotification('session/cancel', cancel)
    agent.onRequest('session/close', close)
    agent.onRequest('session/prompt', async ({ params, client }) => {
      const text = params.prompt[0]
      if (text.type !== 'text') throw new Error('Expected text prompt')
      received.push(text.text)
      const previous = pending.at(-1)
      const response = new Promise<PromptResponse>((resolve) => pending.push(resolve))
      if (previous) {
        previous({ stopReason: received.length === 2 ? 'end_turn' : 'cancelled' })
        // Model the native acknowledgement arriving before the steered output.
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      await client.notify('session/update', {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `running ${text.text}` } },
      })
      return response
    })

    const { id } = await provider.createSession({ cwd })
    const { turnId } = await provider.startTurn(id, [{ type: 'text', text: 'first' }])
    const journal = () => new AgyTurnJournal(path.join(cwd, 'antigravity-active-turns.json')).pending()
    await vi.waitFor(() => expect(received).toEqual(['first']))

    for (const text of ['second', 'third']) {
      await provider.steer(id, turnId, [{ type: 'text', text }])
      await vi.waitFor(() =>
        expect(events).toContainEqual(expect.objectContaining({ kind: 'delta', turnId, text: `running ${text}` })),
      )
      expect(provider.hasActiveTurn).toBe(true)
      expect((await provider.resumeSession(id))?.status).toBe('working')
      expect((await provider.getTranscript(id))?.turns[0]).toMatchObject({ id: turnId, status: 'inProgress' })
      expect(journal()).toEqual([id])
      expect(events.filter((event) => event.kind === 'turn.completed')).toHaveLength(0)
    }
    expect(received).toEqual(['first', 'second', 'third'])
    expect(cancel).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()

    pending.at(-1)?.({ stopReason: 'end_turn' })
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    expect(journal()).toEqual([])
    expect(events.filter((event) => event.kind === 'turn.started')).toHaveLength(1)
    expect(events.filter((event) => event.kind === 'turn.completed')).toEqual([
      expect.objectContaining({ turnId, status: 'completed' }),
    ])
    const items = (await provider.getTranscript(id))?.turns[0]?.items ?? []
    expect(items.filter((item) => item.kind === 'message' && item.role === 'user')).toEqual(
      ['first', 'second', 'third'].map((text) => expect.objectContaining({ text })),
    )
  })

  it('keeps earlier work active when a steer is rejected and permits another steer', async () => {
    let finish: ((response: PromptResponse) => void) | undefined
    agent.onRequest('session/new', () => ({ sessionId: 'steer-error' }))
    agent.onRequest('session/prompt', ({ params }) => {
      const input = params.prompt[0]
      if (input.type === 'text' && input.text === 'rejected') throw new RequestError(-32603, 'steer rejected')
      finish?.({ stopReason: 'end_turn' })
      return new Promise<PromptResponse>((resolve) => {
        finish = resolve
      })
    })
    agent.onNotification('session/cancel', () => finish?.({ stopReason: 'cancelled' }))
    const { id } = await provider.createSession({ cwd })
    const { turnId } = await provider.startTurn(id, [{ type: 'text', text: 'first' }])
    await vi.waitFor(() => expect(finish).toBeDefined())
    const first = finish
    await provider.steer(id, turnId, [{ type: 'text', text: 'rejected' }])
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({ kind: 'item.completed', turnId, item: expect.objectContaining({ kind: 'error' }) }),
      ),
    )
    expect(provider.hasActiveTurn).toBe(true)
    await provider.steer(id, turnId, [{ type: 'text', text: 'retry' }])
    await vi.waitFor(() => expect(finish).not.toBe(first))
    finish?.({ stopReason: 'end_turn' })
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    expect(events.filter((event) => event.kind === 'turn.completed')).toEqual([
      expect.objectContaining({ turnId, status: 'completed' }),
    ])
  })

  it.each(['streamed warning', 'RPC error'])('reattaches the same session after a model lookup %s', async (failure) => {
    const error = 'failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found'
    const close = vi.fn(() => ({}))
    const oldPrompt = vi.fn()
    agent
      .onRequest('session/new', () => ({ sessionId: 'missing-model', configOptions }))
      .onRequest('session/close', close)
      .onRequest('session/prompt', async ({ client, params }) => {
        oldPrompt(params)
        if (failure === 'RPC error') throw new RequestError(-32603, error)
        for (const text of [
          '⚠️ failed to construct executor: unknown model key ',
          'MODEL_PLACEHOLDER_M532: model not found\nError ID: test',
        ]) {
          await client.notify('session/update', {
            sessionId: params.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
          })
        }
        return { stopReason: 'end_turn' }
      })
    const fresh = mockAgent()
    const load = vi.fn(() => ({ configOptions }))
    const prompt = vi.fn(() => ({ stopReason: 'end_turn' as const }))
    const configure = vi.fn(() => ({ configOptions }))
    fresh
      .onRequest('session/load', load)
      .onRequest('session/set_config_option', configure)
      .onRequest('session/prompt', prompt)

    const { id } = await provider.createSession({ cwd })
    nextAgent = () => fresh
    const first = await provider.startTurn(id, [{ type: 'text', text: 'original message' }])
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({ kind: 'turn.completed', turnId: first.turnId, status: 'failed' }),
      ),
    )
    expect((await provider.getTranscript(id))?.turns.at(-1)?.status).toBe('failed')
    expect(new AgyTurnJournal(path.join(cwd, 'antigravity-active-turns.json')).pending()).toEqual([])
    expect(oldPrompt).toHaveBeenCalledTimes(1)
    expect(load).not.toHaveBeenCalled()
    expect(launchKeys).toHaveLength(1)

    const second = await provider.startTurn(id, [{ type: 'text', text: 'continue' }], { model: 'gemini-a' })
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({ kind: 'turn.completed', turnId: second.turnId, status: 'completed' }),
      ),
    )
    expect(close).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ params: { sessionId: 'missing-model' } }))
    expect(load).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ params: expect.objectContaining({ sessionId: 'missing-model' }) }),
    )
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(load.mock.invocationCallOrder[0])
    expect(configure).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ params: { sessionId: 'missing-model', configId: 'model', value: 'gemini-a' } }),
    )
    expect(prompt).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        params: {
          sessionId: 'missing-model',
          prompt: [{ type: 'text', text: 'continue' }],
        },
      }),
    )
    expect((await provider.getTranscript(id))?.turns.map((turn) => turn.status)).toEqual(['failed', 'completed'])
  })

  it('continues with a usable native default after the remembered model disappears', async () => {
    const freshOptions = [
      {
        ...configOptions[0],
        currentValue: 'gemini-b',
        options: [{ value: 'gemini-b', name: 'Gemini B' }],
      },
    ]
    agent
      .onRequest('session/new', () => ({ sessionId: 'rotated-model', configOptions }))
      .onRequest('session/close', () => ({}))
      .onRequest('session/prompt', () => {
        throw new RequestError(-32603, 'unknown model key MODEL_PLACEHOLDER_M532: model not found')
      })
    const resume = vi.fn(() => ({ configOptions: freshOptions }))
    const prompt = vi.fn(() => ({ stopReason: 'end_turn' as const }))
    const fresh = mockAgent(false, true)
      .onRequest('session/resume', resume)
      .onRequest('session/close', () => ({}))
      .onRequest('session/set_config_option', () => ({ configOptions: freshOptions }))
      .onRequest('session/prompt', prompt)
    const session = await provider.createSession({ cwd })
    await provider.startTurn(session.id, [{ type: 'text', text: 'first' }])
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    nextAgent = () => fresh
    await expect(
      provider.startTurn(session.id, [{ type: 'text', text: 'preserve draft' }], { model: 'gemini-a' }),
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(prompt).not.toHaveBeenCalled()
    expect((await provider.getTranscript(session.id))?.turns).toHaveLength(1)

    await provider.startTurn(session.id, [{ type: 'text', text: 'retry without a model override' }])
    await vi.waitFor(() => expect(provider.hasActiveTurn).toBe(false))
    expect(resume).toHaveBeenCalledTimes(2)
    expect(resume).toHaveBeenLastCalledWith(
      expect.objectContaining({ params: { sessionId: 'rotated-model', cwd, mcpServers: [] } }),
    )
    expect(prompt).toHaveBeenCalledTimes(1)
    expect((await provider.getSession(session.id))?.model).toBe('gemini-b')
    expect((await provider.getTranscript(session.id))?.turns.map(({ status }) => status)).toEqual([
      'failed',
      'completed',
    ])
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
