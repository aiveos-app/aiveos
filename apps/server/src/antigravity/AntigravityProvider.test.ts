import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import {
  AgentApp,
  PROTOCOL_VERSION,
  RequestError,
  type ClientConnection,
  type PromptResponse,
  type SessionConfigOption,
} from '@agentclientprotocol/sdk'
import type { AgentEvent } from '@aiveos/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config.js'
import { registry } from '../providers/registry.js'
import { registerSessionRoutes } from '../routes/sessions.js'
import { AntigravityProvider } from './AntigravityProvider.js'
import { nativeApiKeyConnection, nativeHistoryRevision, type connectCli } from './connection.js'
import { acpModelId } from './modelGateway.js'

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
  nativeConnection = undefined
  launchKeys = []
  baseUrl = ''
  models = []
  launchUrls = []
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
    connect: async (client, _cwd, _bin, key, url) => {
      launchKeys.push(key)
      launchUrls.push(url)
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

describe('Antigravity ACP models and authentication', () => {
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

    const [discovered, status] = await Promise.all([provider.listModels(), provider.probe()])
    expect(discovered.map(({ id }) => id)).toEqual(['gemini-a', 'gemini-b'])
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

  it('uses the legacy native model picker when AGY sends no model config option', async () => {
    const legacyModels = {
      currentModelId: 'gemini-a',
      availableModels: configOptions[0].options.map(({ value, name }) => ({ modelId: value, name })),
    }
    const select = vi.fn(() => ({}))
    agent
      .onRequest('session/new', () => ({ sessionId: 'legacy', models: legacyModels }))
      .onRequest('session/set_model', { parse: (value) => value }, select)
      .onRequest('session/prompt', () => ({ stopReason: 'end_turn' }))
    const session = await provider.createSession({ cwd, model: 'gemini-b' })
    expect((await provider.listModels()).map(({ id }) => id)).toEqual(['gemini-a', 'gemini-b'])
    expect(session.model).toBe('gemini-b')
    expect(select).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ params: { sessionId: 'legacy', modelId: 'gemini-b' } }),
    )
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
    await expect(provider.createSession({ cwd })).rejects.toThrow('完成 Google 登录')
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
})
