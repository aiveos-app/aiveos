import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeAgentConfigStore } from '../agents/nativeConfig.js'
import { AppServerClient } from './AppServerClient.js'
import { readProviderModels } from '../providers/modelCache.js'
import { CodexProvider } from './CodexProvider.js'
import {
  ProviderDispatchRejectedError,
  SessionNotFoundError,
  SessionProviderMismatchError,
} from '../providers/types.js'
import { normalizeItem } from './mapEvents.js'
import { AppServerSupervisor } from './supervisor.js'
import * as nativeProvider from '../agents/codexNativeProvider.js'

describe('CodexProvider session listing', () => {
  beforeEach(() => {
    vi.spyOn(AppServerSupervisor.prototype, 'modelProvider', 'get').mockReturnValue('OpenAI')
  })
  afterEach(() => vi.restoreAllMocks())

  it('keeps the native history scope stable while the app-server starts', () => {
    const native = vi.spyOn(nativeProvider, 'codexNativeModelProvider').mockReturnValue('openai')
    const supervisor = vi.spyOn(AppServerSupervisor.prototype, 'modelProvider', 'get').mockReturnValue(undefined)
    const provider = new CodexProvider({ workspaceRoots: [] })
    const coldScope = provider.historyScope()
    expect(native).toHaveBeenCalledOnce()
    supervisor.mockReturnValue('openai')
    expect(provider.historyScope()).toBe(coldScope)
  })

  it('leaves sessions unloaded after a manual restart while retaining automatic recovery', async () => {
    let client: AppServerClient | undefined
    vi.spyOn(AppServerClient.prototype, 'start').mockImplementation(async function (this: AppServerClient) {
      client = this
    })
    vi.spyOn(AppServerSupervisor.prototype, 'start').mockResolvedValue()
    const restart = vi.spyOn(AppServerSupervisor.prototype, 'restart').mockResolvedValue()
    const provider = new CodexProvider({ workspaceRoots: [] })
    const reconnected = vi.fn()
    provider.on('reconnected', reconnected)
    await provider.start()
    await provider.restartAppServer(true)
    expect(restart).toHaveBeenCalledOnce()

    client?.emit('reconnected')
    expect(reconnected).not.toHaveBeenCalled()

    client?.emit('reconnected')
    expect(reconnected).toHaveBeenCalledOnce()
    await provider.stop()
  })

  it('starts Codex when applying a profile after the initial startup failed', async () => {
    const start = vi.spyOn(AppServerSupervisor.prototype, 'start').mockRejectedValueOnce(new Error('invalid config'))
    start.mockResolvedValueOnce(undefined)
    const restart = vi.spyOn(AppServerSupervisor.prototype, 'restart').mockResolvedValue()
    const clientStart = vi.spyOn(AppServerClient.prototype, 'start').mockResolvedValue()
    const provider = new CodexProvider({ workspaceRoots: [] })

    await expect(provider.start()).rejects.toThrow('invalid config')
    await provider.restartAppServer()
    expect(restart).toHaveBeenCalledOnce()
    expect(clientStart).toHaveBeenCalledOnce()
    await provider.stop()
  })

  it('lists sessions from every model provider after a profile switch', async () => {
    const request = vi.spyOn(AppServerClient.prototype, 'request').mockResolvedValue({ data: [] })
    const provider = new CodexProvider({ workspaceRoots: [] })

    await provider.listSessions()

    expect(request).toHaveBeenCalledWith(
      'thread/list',
      expect.objectContaining({
        // An empty list is Codex app-server's explicit "all providers" value.
        modelProviders: [],
      }),
    )
    await provider.stop()
  })

  it('discovers loaded global skills through the existing connection without starting another process', async () => {
    vi.spyOn(AppServerClient.prototype, 'isReady', 'get').mockReturnValue(true)
    const skill = { path: 'C:/user/.codex/skills/demo/SKILL.md', name: 'demo', scope: 'user' }
    const request = vi.spyOn(AppServerClient.prototype, 'request').mockResolvedValue({ data: [{ skills: [skill] }] })
    const start = vi.spyOn(AppServerSupervisor.prototype, 'start')
    const provider = new CodexProvider({ workspaceRoots: ['C:/workspace'] })
    await expect(provider.listGlobalSkills()).resolves.toEqual([skill])
    expect(request).toHaveBeenCalledWith('skills/list', { cwds: ['C:/workspace'], forceReload: true })
    expect(start).not.toHaveBeenCalled()
    await provider.stop()
  })

  it('keeps document browsing independent of an offline Codex process', async () => {
    const start = vi.spyOn(AppServerSupervisor.prototype, 'start')
    const request = vi.spyOn(AppServerClient.prototype, 'request')
    const provider = new CodexProvider({ workspaceRoots: [] })
    await expect(provider.listGlobalSkills()).rejects.toThrow('offline')
    expect(start).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    await provider.stop()
  })

  it('collects visible Codex pages once and retains effort metadata', async () => {
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockResolvedValueOnce({
        data: [{ id: 'one', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }],
        nextCursor: 'next',
      })
      .mockResolvedValueOnce({
        data: [{ id: 'one' }, { id: 'two' }, { id: 'internal', hidden: true }],
        nextCursor: 'next',
      })
    const provider = new CodexProvider({ workspaceRoots: [] })
    expect(await provider.listModels()).toMatchObject([{ id: 'one', efforts: ['high'] }, { id: 'two' }])
    expect(request).toHaveBeenLastCalledWith('model/list', { cursor: 'next' })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('supplements native models from a gateway and tolerates a failed lookup', async () => {
    vi.spyOn(AppServerClient.prototype, 'request').mockResolvedValue({ data: [{ id: 'one', displayName: 'Native' }] })
    vi.spyOn(NativeAgentConfigStore.prototype, 'codexModelSource').mockImplementation(() => ({
      model: 'local',
      gateway: { url: new URL('https://gateway.example.test/v1'), headers: new Headers() },
    }))
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: 'one' }, { id: 'extra', context_length: 50000 }, { id: 'extra' }, { id: 'codex-auto-review' }],
        }),
      )
      .mockRejectedValueOnce(new Error('offline'))
    const provider = new CodexProvider({ workspaceRoots: [], stateDir: 'test' })
    expect(await provider.listModels()).toMatchObject([
      { id: 'local' },
      { id: 'one', displayName: 'Native' },
      { id: 'extra', contextWindow: 50000 },
    ])
    expect(String(fetch.mock.calls[0][0])).toBe('https://gateway.example.test/v1/models')
    expect(fetch.mock.calls[0][1]?.redirect).toBe('error')
    expect(await provider.listModels()).toMatchObject([{ id: 'local' }, { id: 'one' }])
  })

  it('shares the picker with probes and keeps gateway models if refreshing the gateway fails', async () => {
    vi.spyOn(AppServerClient.prototype, 'isReady', 'get').mockReturnValue(true)
    const request = vi.spyOn(AppServerClient.prototype, 'request').mockResolvedValue({
      data: [{ id: 'one', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }],
    })
    vi.spyOn(NativeAgentConfigStore.prototype, 'codexModelSource').mockImplementation(() => ({
      model: 'one',
      gateway: { url: new URL('https://gateway.example.test/v1'), headers: new Headers() },
    }))
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ data: ['extra'] }))
      .mockRejectedValueOnce(new Error('gateway unavailable'))
    const provider = new CodexProvider({ workspaceRoots: [], stateDir: 'test' })
    const [status, first] = await Promise.all([provider.probe(), readProviderModels(provider)])
    expect(status.available).toBe(true)
    expect(first.data).toMatchObject([{ id: 'one', efforts: ['high'] }, { id: 'extra' }])
    await provider.probe()
    expect(request).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
    expect(await readProviderModels(provider, undefined, true)).toMatchObject({ data: first.data, stale: true })
  })

  it('updates the native catalogue when the configured gateway has no model endpoint', async () => {
    vi.spyOn(AppServerClient.prototype, 'request')
      .mockResolvedValueOnce({ data: [{ id: 'one' }] })
      .mockResolvedValueOnce({ data: [{ id: 'two' }] })
    vi.spyOn(NativeAgentConfigStore.prototype, 'codexModelSource').mockImplementation(() => ({
      model: '',
      gateway: { url: new URL('https://gateway.example.test/v1'), headers: new Headers() },
    }))
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }))
    const provider = new CodexProvider({ workspaceRoots: [], stateDir: 'test' })
    expect((await readProviderModels(provider)).data).toMatchObject([{ id: 'one' }])
    expect((await readProviderModels(provider, undefined, true)).data).toMatchObject([{ id: 'two' }])
  })

  it('limits the model picker to the active profile models', async () => {
    vi.spyOn(AppServerClient.prototype, 'request').mockResolvedValue({
      data: [
        { id: 'first-a', name: 'First A' },
        { id: 'first-b', name: 'First B' },
        { id: 'second-a', name: 'Second A' },
      ],
    })
    const provider = new CodexProvider({
      workspaceRoots: [],
      connection: () => ({
        id: 'profile-0123456789abcdef',
        name: 'First',
        baseUrl: 'https://first.example.test/v1',
        apiKey: 'secret',
        model: 'first-a',
        models: ['first-a', 'first-b'],
        updatedAt: 1,
      }),
    })

    await expect(provider.listModels()).resolves.toEqual([
      { id: 'first-a', displayName: 'First A', efforts: undefined, defaultEffort: undefined },
      { id: 'first-b', displayName: 'First B', efforts: undefined, defaultEffort: undefined },
    ])
    await provider.stop()
  })

  it('inherits reasoning efforts for newer or hidden Codex models from sibling catalog entries and gateway metadata', async () => {
    vi.spyOn(AppServerClient.prototype, 'request').mockResolvedValue({
      data: [
        {
          id: 'gpt-6.2-astra',
          displayName: 'GPT-6.2-Astra',
          supportedReasoningEfforts: [
            { reasoningEffort: 'low' },
            { reasoningEffort: 'medium' },
            { reasoningEffort: 'high' },
            { reasoningEffort: 'xhigh' },
            { reasoningEffort: 'max' },
            { reasoningEffort: 'ultra' },
          ],
          defaultReasoningEffort: 'low',
        },
        {
          id: 'gpt-6.3-hidden',
          hidden: true,
          supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
          defaultReasoningEffort: 'high',
        },
      ],
    })
    vi.spyOn(NativeAgentConfigStore.prototype, 'codexModelSource').mockImplementation(() => ({
      model: 'gpt-6.3-astra',
      gateway: { url: new URL('https://gateway.example.test/v1'), headers: new Headers() },
    }))
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        data: [
          { id: 'gpt-6.3-astra' },
          { id: 'gpt-6.3-hidden' },
          { id: 'gpt-6.4-custom', supported_reasoning_efforts: ['low', 'high'], default_reasoning_effort: 'high' },
        ],
      }),
    )

    const provider = new CodexProvider({ workspaceRoots: [], stateDir: 'test' })
    const list = await provider.listModels()
    expect(list.find((m) => m.id === 'gpt-6.3-astra')).toMatchObject({
      efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      defaultEffort: 'low',
    })
    expect(list.find((m) => m.id === 'gpt-6.3-hidden')).toMatchObject({
      efforts: ['medium', 'high'],
      defaultEffort: 'high',
    })
    expect(list.find((m) => m.id === 'gpt-6.4-custom')).toMatchObject({
      efforts: ['low', 'high'],
      defaultEffort: 'high',
    })
    await provider.stop()
  })

  it('resumes an existing thread with the active profile provider', async () => {
    const request = vi.spyOn(AppServerClient.prototype, 'request').mockResolvedValue({
      thread: { id: 'thread-1', name: 'Existing', status: 'idle', model: 'gpt-4o' },
      cwd: 'C:/workspace',
    })
    const provider = new CodexProvider({
      workspaceRoots: [],
      connection: () => ({
        id: 'profile-0123456789abcdef',
        name: 'Custom gateway',
        baseUrl: 'https://gateway.example.test/v1',
        apiKey: 'secret',
        model: 'compatible-model',
        models: ['compatible-model'],
        updatedAt: 1,
      }),
    })

    await provider.resumeSession('thread-1')

    expect(request).toHaveBeenCalledWith(
      'thread/resume',
      expect.objectContaining({
        threadId: 'thread-1',
        modelProvider: 'OpenAI',
      }),
    )
    await provider.stop()
  })

  it('uses Codex native provider casing when no profile is active', async () => {
    const request = vi.spyOn(AppServerClient.prototype, 'request').mockResolvedValue({
      thread: { id: 'thread-1', name: 'Existing', status: 'idle', model: 'gpt-6.1-sol' },
      cwd: 'C:/workspace',
    })
    const provider = new CodexProvider({ workspaceRoots: [], connection: () => undefined })

    await provider.resumeSession('thread-1')

    expect(request).toHaveBeenCalledWith(
      'thread/resume',
      expect.objectContaining({ threadId: 'thread-1', modelProvider: 'OpenAI' }),
    )
    await provider.stop()
  })

  it('opens a saved thread when the active profile cannot resume its old model', async () => {
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockRejectedValueOnce(new Error('model provider mismatch: model is not configured'))
      .mockResolvedValueOnce({
        thread: { id: 'thread-1', name: 'Existing', status: 'idle', model: 'old-model' },
        cwd: 'C:/workspace',
      })
    const provider = new CodexProvider({
      workspaceRoots: [],
      connection: () => ({
        id: 'profile-0123456789abcdef',
        name: 'New gateway',
        baseUrl: 'https://new.example.test/v1',
        apiKey: 'secret',
        model: 'new-model',
        models: ['new-model'],
        updatedAt: 1,
      }),
    })

    await expect(provider.resumeSession('thread-1')).resolves.toMatchObject({
      id: 'thread-1',
      model: 'old-model',
    })
    expect(request).toHaveBeenNthCalledWith(2, 'thread/read', { threadId: 'thread-1', includeTurns: false })
    await provider.stop()
  })

  it('recovers metadata from the unfiltered durable list when the thread is unloaded', async () => {
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockRejectedValueOnce(new Error('thread not loaded: thread-1'))
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({
        data: [{ id: 'thread-1', name: 'Saved', status: 'idle', model: 'old-model', cwd: 'C:/workspace' }],
      })

    const provider = new CodexProvider({ workspaceRoots: [] })

    await expect(provider.getSession('thread-1')).resolves.toMatchObject({
      id: 'thread-1',
      title: 'Saved',
      model: 'old-model',
      archived: true,
    })
    expect(request).toHaveBeenNthCalledWith(
      2,
      'thread/list',
      expect.objectContaining({ modelProviders: [], archived: false }),
    )
    expect(request).toHaveBeenNthCalledWith(
      3,
      'thread/list',
      expect.objectContaining({ modelProviders: [], archived: true }),
    )
    await provider.stop()
  })

  it('resumes a durable thread before its first turn after an app-server restart', async () => {
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockRejectedValueOnce(new Error('thread not loaded: thread-1'))
      .mockResolvedValueOnce({
        data: [{ id: 'thread-1', name: 'Saved', status: 'idle', model: 'old-model', cwd: 'C:/workspace' }],
      })
      .mockResolvedValueOnce({
        thread: { id: 'thread-1', name: 'Saved', status: 'idle', model: 'old-model' },
        cwd: 'C:/workspace',
      })
      .mockResolvedValueOnce({ turn: { id: 'turn-1' } })

    const provider = new CodexProvider({ workspaceRoots: [] })

    // This is what registry.forSession does before routing the websocket turn.
    await expect(provider.getSession('thread-1')).resolves.toMatchObject({ id: 'thread-1' })
    await expect(provider.startTurn('thread-1', [{ type: 'text', text: 'continue' }])).resolves.toEqual({
      turnId: 'turn-1',
    })
    expect(request).toHaveBeenNthCalledWith(3, 'thread/resume', expect.objectContaining({ threadId: 'thread-1' }))
    expect(request).toHaveBeenNthCalledWith(4, 'turn/start', expect.objectContaining({ threadId: 'thread-1' }))
    await provider.stop()
  })

  it.each([
    ['aiveos/0.174.0 (Windows)', true],
    ['aiveos/0.173.0 (Windows)', false],
    ['unknown app-server', false],
  ])('uses untrusted native lesson context only on a supported Codex app-server (%s)', async (userAgent, supported) => {
    vi.spyOn(AppServerSupervisor.prototype, 'start').mockResolvedValue()
    vi.spyOn(AppServerClient.prototype, 'start').mockImplementation(async function (this: AppServerClient) {
      this.emit('ready', { userAgent, platformOs: 'windows' })
    })
    vi.spyOn(AppServerClient.prototype, 'isReady', 'get').mockReturnValue(true)
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockResolvedValueOnce({ thread: { id: 'thread-1', status: 'idle', cwd: 'C:/workspace' } })
      .mockResolvedValueOnce({ turn: { id: 'turn-1' } })
      .mockResolvedValueOnce({ turn: { id: 'turn-2' } })
    const provider = new CodexProvider({ workspaceRoots: ['C:/workspace'] })
    await provider.start()
    expect(provider.supportsLessonContext).toBe(supported)
    const lessonContext = 'Project reminder: verify behavior with the existing tests.'
    await expect(
      provider.startTurn('thread-1', [{ type: 'text', text: 'first prompt' }], { lessonContext }),
    ).resolves.toEqual({
      turnId: 'turn-1',
    })
    expect(request).toHaveBeenNthCalledWith(2, 'turn/start', {
      threadId: 'thread-1',
      input: [{ type: 'text', text: 'first prompt', text_elements: [] }],
      summary: 'detailed',
      ...(supported
        ? {
            additionalContext: {
              'aiveos.lessons': { kind: 'untrusted', name: 'aiveos_lessons', value: lessonContext },
            },
          }
        : {}),
    })
    await provider.startTurn('thread-1', [{ type: 'text', text: 'follow-up' }])
    expect(request).toHaveBeenNthCalledWith(3, 'turn/start', {
      threadId: 'thread-1',
      input: [{ type: 'text', text: 'follow-up', text_elements: [] }],
      summary: 'detailed',
    })
    await provider.stop()
  })

  it.each([true, false])(
    'preserves the original message when handing off to Codex (native context: %s)',
    async (native) => {
      vi.spyOn(AppServerSupervisor.prototype, 'start').mockResolvedValue()
      vi.spyOn(AppServerClient.prototype, 'start').mockImplementation(async function (this: AppServerClient) {
        this.emit('ready', { userAgent: native ? 'aiveos/0.174.0' : 'older-server', platformOs: 'windows' })
      })
      vi.spyOn(AppServerClient.prototype, 'isReady', 'get').mockReturnValue(true)
      const request = vi
        .spyOn(AppServerClient.prototype, 'request')
        .mockResolvedValueOnce({ thread: { id: 'thread-1', status: 'idle', cwd: 'C:/workspace' } })
        .mockResolvedValueOnce({ turn: { id: 'turn-1' } })
      const provider = new CodexProvider({ workspaceRoots: [] })
      await provider.start()
      try {
        await expect(
          provider.startTurn('thread-1', [{ type: 'text', text: 'Continue' }], {
            dispatchId: 'send-1',
            handoffContext: 'Previous steps',
          }),
        ).resolves.toEqual({ turnId: 'turn-1', nativeAccepted: true })
        const params = request.mock.calls[1]?.[1] as {
          clientUserMessageId: string
          input: unknown[]
          additionalContext?: unknown
        }
        expect(params.clientUserMessageId).toBe('send-1')
        if (native) {
          expect(params.additionalContext).toEqual({
            'aiveos.handoff': { kind: 'untrusted', name: 'aiveos_handoff', value: 'Previous steps' },
          })
          expect(params.input).toHaveLength(1)
        } else {
          expect(params.additionalContext).toBeUndefined()
          expect(params.input).toHaveLength(2)
        }
        expect(normalizeItem({ type: 'userMessage', id: 'item-1', content: params.input })).toMatchObject({
          text: 'Continue',
        })
        await expect(provider.findDispatchedTurn('thread-1', 'send-1')).resolves.toEqual({ turnId: 'turn-1' })
        expect(request).toHaveBeenCalledTimes(2)
      } finally {
        await provider.stop()
      }
    },
  )

  it('reconciles a lost response with a matching client ID in native history', async () => {
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockResolvedValueOnce({ thread: { id: 'thread-1', status: 'idle', cwd: 'C:/workspace' } })
      .mockRejectedValueOnce(new Error('app-server connection closed'))
      .mockResolvedValueOnce({
        data: [
          { id: 'turn-unrelated', items: [{ type: 'userMessage', clientId: 'other-send' }] },
          { id: 'turn-recovered', items: [{ type: 'userMessage', clientId: 'send-1' }] },
        ],
      })
    const provider = new CodexProvider({ workspaceRoots: [] })
    try {
      await expect(provider.startTurn('thread-1', [], { dispatchId: 'send-1' })).rejects.toThrow('connection closed')
      await expect(provider.findDispatchedTurn('thread-1', 'send-1')).resolves.toEqual({ turnId: 'turn-recovered' })
      expect(request).toHaveBeenNthCalledWith(3, 'thread/turns/list', expect.objectContaining({ threadId: 'thread-1' }))
      request.mockRejectedValueOnce(Object.assign(new Error('invalid params'), { code: -32602 }))
      await expect(provider.startTurn('thread-1', [], { dispatchId: 'send-2' })).rejects.toBeInstanceOf(
        ProviderDispatchRejectedError,
      )
    } finally {
      await provider.stop()
    }
  })

  it('preserves the resume failure when only durable metadata can be recovered', async () => {
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockRejectedValueOnce(new Error('no rollout found for thread id thread-1'))
      .mockRejectedValueOnce(new Error('thread not loaded: thread-1'))
      .mockResolvedValueOnce({
        data: [{ id: 'thread-1', name: 'Saved', status: 'idle', model: 'old-model', cwd: 'C:/workspace' }],
      })

    const provider = new CodexProvider({ workspaceRoots: [] })

    await expect(provider.startTurn('thread-1', [{ type: 'text', text: 'continue' }])).rejects.toThrow(
      'no rollout found',
    )
    expect(request).not.toHaveBeenCalledWith('turn/start', expect.anything())
    await provider.stop()
  })

  it('recognizes the newer thread-not-found wording', async () => {
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockRejectedValueOnce(new Error('thread not found: thread-1'))
    const provider = new CodexProvider({ workspaceRoots: [] })

    await expect(provider.deleteSession('thread-1')).rejects.toBeInstanceOf(SessionNotFoundError)
    expect(request).toHaveBeenCalledWith('thread/delete', { threadId: 'thread-1' })
    await provider.stop()
  })

  it('resumes a thread whose metadata is readable but whose status is notLoaded', async () => {
    const thread = { id: 'thread-1', name: 'Saved', status: { type: 'notLoaded' }, cwd: 'C:/workspace' }
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockResolvedValueOnce({ thread })
      .mockResolvedValueOnce({ thread: { ...thread, status: { type: 'idle' } } })
      .mockResolvedValueOnce({ turn: { id: 'turn-1' } })
    const provider = new CodexProvider({ workspaceRoots: [] })

    await provider.getSession('thread-1')
    await expect(provider.startTurn('thread-1', [{ type: 'text', text: 'continue' }])).resolves.toEqual({
      turnId: 'turn-1',
    })
    expect(request).toHaveBeenNthCalledWith(2, 'thread/resume', expect.objectContaining({ threadId: 'thread-1' }))
    expect(request).toHaveBeenNthCalledWith(3, 'turn/start', expect.objectContaining({ threadId: 'thread-1' }))
    await provider.stop()
  })

  it('keeps history readable but reports a provider mismatch before sending to an unloaded thread', async () => {
    const mismatch = new Error(
      'This chat uses OpenAI, but your current provider is custom. Switch to OpenAI to continue.',
    )
    const saved = { thread: { id: 'thread-1', name: 'Saved', status: { type: 'notLoaded' } } }
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockRejectedValueOnce(mismatch)
      .mockResolvedValueOnce(saved)
      .mockRejectedValueOnce(mismatch)
    const provider = new CodexProvider({ workspaceRoots: [] })

    await expect(provider.resumeSession('thread-1')).rejects.toBeInstanceOf(SessionProviderMismatchError)
    await expect(provider.getSession('thread-1')).resolves.toMatchObject({ id: 'thread-1' })
    await expect(provider.startTurn('thread-1', [{ type: 'text', text: 'continue' }])).rejects.toMatchObject({
      code: 'session_provider_mismatch',
      sessionId: 'thread-1',
    })
    expect(request).not.toHaveBeenCalledWith('turn/start', expect.anything())
    await provider.stop()
  })

  it('reports a removed provider as copyable without mistaking model or policy errors for a key mismatch', async () => {
    const request = vi.spyOn(AppServerClient.prototype, 'request')
    const provider = new CodexProvider({ workspaceRoots: [] })
    request.mockRejectedValueOnce(
      new Error(
        'This chat uses model provider “old”, which is no longer configured. Restore this provider’s configuration to continue.',
      ),
    )
    await expect(provider.resumeSession('thread-1')).rejects.toBeInstanceOf(SessionProviderMismatchError)
    expect(request).toHaveBeenCalledTimes(1)

    const policyError = new Error('Your organization does not allow this model provider.')
    request.mockRejectedValueOnce(policyError).mockResolvedValueOnce({ thread: null })
    await expect(provider.resumeSession('thread-1')).rejects.toBe(policyError)
    await provider.stop()
  })

  it('copies history to a new id with the current provider and profile model, then sends only to the copy', async () => {
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockResolvedValueOnce({
        thread: { id: 'copy-1', name: 'Saved', status: { type: 'idle' }, model: 'old-model' },
        model: 'new-model',
        cwd: 'C:/workspace',
      })
      .mockResolvedValueOnce({ turn: { id: 'turn-copy' } })
    const provider = new CodexProvider({
      workspaceRoots: [],
      connection: () => ({
        id: 'profile-0123456789abcdef',
        name: 'Current',
        baseUrl: 'https://gateway.example.test/v1',
        apiKey: 'secret',
        model: 'new-model',
        models: ['new-model'],
        updatedAt: 1,
      }),
    })
    await expect(provider.forkSession('source-1')).resolves.toMatchObject({ id: 'copy-1', model: 'new-model' })
    expect(request).toHaveBeenNthCalledWith(1, 'thread/fork', {
      threadId: 'source-1',
      modelProvider: 'OpenAI',
      model: 'new-model',
      excludeTurns: true,
      deferGoalContinuation: true,
    })
    await expect(provider.startTurn('copy-1', [{ type: 'text', text: 'continue' }])).resolves.toEqual({
      turnId: 'turn-copy',
    })
    expect(request).toHaveBeenNthCalledWith(2, 'turn/start', expect.objectContaining({ threadId: 'copy-1' }))
    expect(request).not.toHaveBeenCalledWith('thread/resume', expect.anything())
    await provider.stop()
  })

  it('lets an external app-server select the copy provider and model', async () => {
    const request = vi.spyOn(AppServerClient.prototype, 'request').mockResolvedValue({
      thread: { id: 'copy-1', status: { type: 'idle' } },
    })
    const provider = new CodexProvider({ workspaceRoots: [], attachUrl: 'ws://127.0.0.1:8788' })
    await provider.forkSession('source-1')
    expect(request).toHaveBeenCalledWith('thread/fork', {
      threadId: 'source-1',
      excludeTurns: true,
      deferGoalContinuation: true,
    })
    await provider.stop()
  })

  it('forks through the selected Codex turn and names the new thread', async () => {
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockResolvedValueOnce({ thread: { id: 'branch-1', status: { type: 'idle' } } })
      .mockResolvedValueOnce({})
    const provider = new CodexProvider({ workspaceRoots: [] })
    await expect(provider.forkSessionFromTurn('source-1', 'turn-1', '原始会话 分支')).resolves.toMatchObject({
      id: 'branch-1',
      title: '原始会话 分支',
    })
    expect(request).toHaveBeenNthCalledWith(1, 'thread/fork', {
      threadId: 'source-1',
      lastTurnId: 'turn-1',
      excludeTurns: true,
      deferGoalContinuation: true,
    })
    expect(request).toHaveBeenNthCalledWith(2, 'thread/name/set', { threadId: 'branch-1', name: '原始会话 分支' })
    await provider.stop()
  })

  it('loads a compatible model before starting a turn after a profile switch', async () => {
    const request = vi
      .spyOn(AppServerClient.prototype, 'request')
      .mockResolvedValueOnce({
        thread: { id: 'thread-1', name: 'Saved', status: 'idle', model: 'new-model' },
        cwd: 'C:/workspace',
      })
      .mockResolvedValueOnce({ turn: { id: 'turn-1' } })
    const provider = new CodexProvider({
      workspaceRoots: [],
      connection: () => ({
        id: 'profile-0123456789abcdef',
        name: 'New gateway',
        baseUrl: 'https://new.example.test/v1',
        apiKey: 'secret',
        model: 'new-model',
        models: ['new-model'],
        updatedAt: 1,
      }),
    })

    await expect(
      provider.startTurn('thread-1', [{ type: 'text', text: 'continue' }], { model: 'new-model' }),
    ).resolves.toEqual({
      turnId: 'turn-1',
    })
    expect(request).toHaveBeenNthCalledWith(
      1,
      'thread/resume',
      expect.objectContaining({ threadId: 'thread-1', modelProvider: 'OpenAI', model: 'new-model' }),
    )
    expect(request).toHaveBeenNthCalledWith(2, 'turn/start', expect.objectContaining({ threadId: 'thread-1' }))
    await provider.stop()
  })
})

it('logs model metadata fallback warnings without reporting a failed turn', async () => {
  const clientEvents = vi.spyOn(AppServerClient.prototype, 'on')
  const notice = vi.fn()
  const provider = new CodexProvider({ workspaceRoots: [], onNotice: notice })
  try {
    const client = clientEvents.mock.contexts[0] as AppServerClient
    const listener = vi.fn()
    const threadId = 'thread-1'
    const turnId = 'turn-1'
    const message =
      'Model metadata for `gpt-6.2-sol` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.'
    provider.subscribe(listener)

    client.emit('notification', 'warning', { threadId, message })
    expect(notice).toHaveBeenCalledWith(`Codex: ${message}`)
    expect(listener).not.toHaveBeenCalled()

    client.emit('notification', 'error', { threadId, turnId, error: { message: '503 unavailable' }, willRetry: false })
    expect(listener).toHaveBeenCalledWith({
      kind: 'error',
      threadId,
      turnId,
      message: '503 unavailable',
      willRetry: false,
    })
  } finally {
    clientEvents.mockRestore()
    await provider.stop()
  }
})

it('skips thread/list fallback for foreign provider prefixes in getSession', async () => {
  const request = vi.spyOn(AppServerClient.prototype, 'request').mockRejectedValue(new Error('thread not loaded'))
  const provider = new CodexProvider({ workspaceRoots: [] })
  try {
    expect(await provider.getSession('agy:session-123')).toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('thread/read', { threadId: 'agy:session-123', includeTurns: false })
  } finally {
    await provider.stop()
  }
})

it('preserves a pending approval when respond throws and emits approval.resolved on restart', async () => {
  let handler: Parameters<AppServerClient['setServerRequestHandler']>[0] | undefined
  vi.spyOn(AppServerClient.prototype, 'setServerRequestHandler').mockImplementation((fn) => {
    handler = fn
  })
  vi.spyOn(AppServerClient.prototype, 'start').mockResolvedValue()
  vi.spyOn(AppServerClient.prototype, 'close').mockResolvedValue()
  vi.spyOn(AppServerSupervisor.prototype, 'restart').mockResolvedValue()

  const provider = new CodexProvider({ workspaceRoots: [] })
  const events: unknown[] = []
  provider.subscribe((event) => events.push(event))

  try {
    handler?.({
      id: 42,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', command: 'echo hi' },
      respond: () => {
        throw new Error('socket not open')
      },
      fail: () => {},
    })

    expect(provider.pendingApprovalCount).toBe(1)
    await expect(provider.answerApproval('42', 'accept')).rejects.toThrow('socket not open')
    expect(provider.pendingApprovalCount).toBe(1)

    await provider.restartAppServer(true)
    expect(provider.pendingApprovalCount).toBe(0)
    expect(events).toContainEqual({
      kind: 'approval.resolved',
      threadId: 'thread-1',
      requestId: '42',
    })
  } finally {
    await provider.stop()
  }
})
