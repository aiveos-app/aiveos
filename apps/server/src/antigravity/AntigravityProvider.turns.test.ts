import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  AgentApp,
  PROTOCOL_VERSION,
  RequestError,
  type ClientConnection,
  type ContentBlock,
  type CreateElicitationRequest,
  type PromptResponse,
  type RequestPermissionOutcome,
  type SessionConfigOption,
  type SessionUpdate,
} from '@agentclientprotocol/sdk'
import type { AgentEvent, AgentInput } from '@aiveos/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderDispatchRejectedError, UnknownApprovalError } from '../providers/types.js'
import { AntigravityProvider } from './AntigravityProvider.js'
import { nativeHistoryRevision } from './connection.js'
import { AgyTurnJournal } from './turnJournal.js'

let cwd: string
let agent: AgentApp
let nextAgent: () => AgentApp
let provider: AntigravityProvider
let connection: ClientConnection
let events: AgentEvent[]
let launchKeys: (string | undefined)[]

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
  launchKeys = []
  cwd = mkdtempSync(path.join(os.tmpdir(), 'vibe-agy-acp-'))
  agent = mockAgent()
  nextAgent = () => agent
  provider = new AntigravityProvider({
    bin: 'agy',
    workspaceRoots: [cwd],
    stateDir: cwd,
    historyRevision: (id) => nativeHistoryRevision(id, cwd),
    connect: async (client, _cwd, _bin, key) => {
      launchKeys.push(key)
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

describe('Antigravity ACP turns, approvals, and steering', () => {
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
})
