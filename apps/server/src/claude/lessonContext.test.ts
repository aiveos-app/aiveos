import type { Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { getSessionMessages, query } from '@anthropic-ai/claude-agent-sdk'
import { beforeEach, expect, it, vi } from 'vitest'
import { ConversationService } from '../conversations/service.js'
import { ConversationStore } from '../conversations/store.js'
import { ClaudeProvider } from './ClaudeProvider.js'

const prompts = vi.hoisted(() => [] as SDKUserMessage[])

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  getSessionMessages: vi.fn().mockResolvedValue([]),
  // biome-ignore lint/correctness/useYield: The mock records one prompt and emits no SDK messages.
  query: vi.fn(async function* ({ prompt }: { prompt: AsyncIterable<SDKUserMessage> }) {
    for await (const message of prompt) {
      prompts.push(message)
      return
    }
  }),
}))

function mockQuery(stream: AsyncGenerator<SDKMessage>, initializationResult = async () => ({})): Query {
  return Object.assign(stream, { initializationResult, close: vi.fn() }) as unknown as Query
}

beforeEach(() => {
  prompts.length = 0
  vi.mocked(query).mockClear()
})

it.each([false, true])('applies the Claude full-access capability (supported=%s)', async (supported) => {
  const cwd = process.cwd()
  const provider = new ClaudeProvider({ workspaceRoots: [cwd] })
  const getEffectiveUid = process.geteuid
  process.geteuid = () => (supported ? 1000 : 0)
  vi.stubEnv('IS_SANDBOX', undefined)
  vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', undefined)
  const full = { sandbox: 'danger-full-access', approvalPolicy: 'never' } as const
  const effective = supported ? full : { sandbox: 'workspace-write', approvalPolicy: 'on-request' }
  const modes = ['on-request', 'untrusted', 'auto', ...(supported ? ['never'] : [])]
  vi.mocked(query).mockReturnValueOnce(mockQuery((async function* () {})()))
  try {
    expect(await provider.probe()).toMatchObject({ available: true, permissionModes: modes })
    const session = await provider.createSession({ cwd, ...full })
    expect(session).toMatchObject({ ...effective, permissionModes: modes })
    const completed = new Promise<void>((resolve) => {
      provider.subscribe((event) => {
        if (event.kind === 'turn.completed') resolve()
      })
    })
    await provider.startTurn(session.id, [{ type: 'text', text: 'Check the active permissions' }], full)
    await completed
    const options = vi.mocked(query).mock.lastCall?.[0].options
    expect(options?.permissionMode).toBe(supported ? 'bypassPermissions' : 'default')
    expect(options?.allowDangerouslySkipPermissions).toBe(supported ? true : undefined)
  } finally {
    process.geteuid = getEffectiveUid
    vi.unstubAllEnvs()
    await provider.stop()
  }
})

it('adds Lessons to the Claude Code preset for the first turn only', async () => {
  const provider = new ClaudeProvider({ workspaceRoots: [process.cwd()] })
  const { id } = await provider.createSession({ cwd: process.cwd() })
  const lessonContext = 'Reference only. Apply the existing acceptance criteria when relevant.'
  const submit = async (text: string) => {
    const completed = new Promise<void>((resolve) => {
      const unsubscribe = provider.subscribe((event) => {
        if (event.kind !== 'turn.completed') return
        unsubscribe()
        resolve()
      })
    })
    await provider.startTurn(id, [{ type: 'text', text }], { lessonContext })
    await completed
  }
  try {
    expect(provider.supportsLessonContext).toBe(true)
    await submit('Begin the task')
    await submit('Continue the task')
    expect(vi.mocked(query).mock.calls[0]?.[0].options).toMatchObject({
      sessionId: id,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: lessonContext },
    })
    expect(vi.mocked(query).mock.calls[1]?.[0].options).toMatchObject({ resume: id })
    expect(vi.mocked(query).mock.calls[1]?.[0].options?.systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
    })
    expect(prompts.map((message) => message.message.content)).toEqual([
      [{ type: 'text', text: 'Begin the task' }],
      [{ type: 'text', text: 'Continue the task' }],
    ])
  } finally {
    await provider.stop()
  }
})

it('injects handoff context once beside the user prompt and confirms only a native receipt', async () => {
  const provider = new ClaudeProvider({ workspaceRoots: [process.cwd()] })
  const { id } = await provider.createSession({ cwd: process.cwd() })
  let release: () => void = () => undefined
  const dispatched = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.mocked(query).mockImplementationOnce(({ prompt }) => {
    async function* stream(): AsyncGenerator<SDKMessage> {
      if (typeof prompt === 'string') return
      for await (const message of prompt) {
        await dispatched
        yield { type: 'result', subtype: 'success', user_message_uuid: message.uuid } as SDKMessage
        return
      }
    }
    return mockQuery(stream())
  })
  const dispatchId = '6c97aa12-4743-46c4-aca4-332ba42c15d4'
  const receipt = vi.fn()
  const handoffContext = 'Earlier messages for reference'
  try {
    const result = await provider.startTurn(id, [{ type: 'text', text: 'Continue' }], {
      dispatchId,
      handoffContext,
      onDispatchAccepted: receipt,
    })
    expect(result).toEqual({ turnId: `claude:turn:${dispatchId}`, nativeAccepted: false })
    await expect(provider.findDispatchedTurn(id, dispatchId)).resolves.toBeNull()
    expect(receipt).not.toHaveBeenCalled()
    const options = vi.mocked(query).mock.lastCall?.[0].options
    const hook = options?.hooks?.UserPromptSubmit?.[0]?.hooks?.[0]
    const input = {
      session_id: id,
      transcript_path: '',
      cwd: process.cwd(),
      permission_mode: 'default',
      hook_event_name: 'UserPromptSubmit' as const,
      prompt: 'Continue',
      source: 'sdk' as const,
    }
    const signal = new AbortController().signal
    await expect(hook?.(input, undefined, { signal })).resolves.toEqual({
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: handoffContext },
    })
    await expect(hook?.(input, undefined, { signal })).resolves.toEqual({})
    release()
    await vi.waitFor(() => expect(receipt).toHaveBeenCalledExactlyOnceWith(result.turnId))
    await expect(provider.findDispatchedTurn(id, dispatchId)).resolves.toEqual({ turnId: result.turnId })
  } finally {
    release()
    await provider.stop()
  }
})

it('recovers a dispatched Claude turn with its steered inputs after restart', async () => {
  const live = new ClaudeProvider({ workspaceRoots: [process.cwd()] })
  const recovered = new ClaudeProvider({ workspaceRoots: [process.cwd()] })
  const { id } = await live.createSession({ cwd: process.cwd() })
  const inputs: SDKUserMessage[] = []
  vi.mocked(query).mockImplementationOnce(({ prompt }) => {
    async function* stream(): AsyncGenerator<SDKMessage> {
      if (typeof prompt === 'string') return
      for await (const message of prompt) {
        inputs.push(message)
        if (inputs.length === 2) {
          yield {
            type: 'result',
            subtype: 'success',
            user_message_uuids: inputs.map((item) => item.uuid),
          } as SDKMessage
          return
        }
      }
    }
    return mockQuery(stream())
  })
  const dispatchId = '65f4202e-bac0-4d41-a82f-2625e0ca07c1'
  try {
    const { turnId } = await live.startTurn(id, [{ type: 'text', text: 'Open the file' }], { dispatchId })
    await live.steer(id, turnId, [{ type: 'text', text: 'Read its tests too' }])
    await vi.waitFor(() => expect(inputs).toHaveLength(2))
    const parent = { parent_tool_use_id: null, parent_agent_id: null }
    vi.mocked(getSessionMessages).mockResolvedValueOnce([
      { type: 'user', uuid: inputs[0]!.uuid!, session_id: id, message: inputs[0]!.message, ...parent },
      { type: 'user', uuid: inputs[1]!.uuid!, session_id: id, message: inputs[1]!.message, ...parent },
      {
        type: 'assistant',
        uuid: 'assistant-1',
        session_id: id,
        message: { content: [{ type: 'text', text: 'I read the file and its tests.' }] },
        ...parent,
      },
      {
        type: 'user',
        uuid: 'next-independent-prompt',
        session_id: id,
        message: { content: [{ type: 'text', text: 'Another task' }] },
        ...parent,
      },
    ])
    const restored = await recovered.getDispatchedTranscriptTurn(id, dispatchId, turnId)
    expect(restored?.id).toBe(turnId)
    expect(restored?.items.flatMap((item) => (item.kind === 'message' ? [item.text] : []))).toEqual([
      'Open the file',
      'Read its tests too',
      'I read the file and its tests.',
    ])
  } finally {
    await live.stop()
    await recovered.stop()
  }
})

it('settles a startup refusal in the conversation queue and keeps the fresh native session for the next send', async () => {
  const cwd = process.cwd()
  const provider = new ClaudeProvider({ workspaceRoots: [cwd] })
  const store = new ConversationStore()
  const service = new ConversationService(store, {
    provider: () => provider,
    locate: async () => provider,
    checkDirectory: async (directory) => directory,
    startTurn: (agent, id, input, options) => agent.startTurn(id, input, options),
    warn: vi.fn(),
  })
  const unsubscribe = provider.subscribe((event) => service.capture(provider, event))
  service.start(() => undefined)
  const session = service.register(provider, await provider.createSession({ cwd }))
  let readPrompt: Promise<IteratorResult<SDKUserMessage>> | undefined
  const refused = mockQuery((async function* () {})(), async () => {
    throw new Error(
      'Claude Code process exited with code 1. stderr: --dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons',
    )
  })
  vi.mocked(query).mockImplementationOnce(({ prompt }) => {
    if (typeof prompt !== 'string') readPrompt = prompt[Symbol.asyncIterator]().next()
    return refused
  })
  vi.mocked(query).mockImplementationOnce(({ prompt }) => {
    async function* stream(): AsyncGenerator<SDKMessage> {
      if (typeof prompt === 'string') return
      for await (const message of prompt) {
        yield { type: 'result', subtype: 'success', is_error: false, user_message_uuid: message.uuid } as SDKMessage
        return
      }
    }
    return mockQuery(stream())
  })
  const send = {
    type: 'conversation.send',
    threadId: session.id,
    clientMessageId: 'root-startup',
    target: { provider: 'claude' },
    input: [{ type: 'text', text: 'Verify the Runner' }],
    approvalPolicy: 'never',
    sandbox: 'danger-full-access',
  } as const
  try {
    await service.enqueue({ ...send, input: [...send.input] })
    await vi.waitFor(() => {
      expect(store.getOperation(session.id, send.clientMessageId)).toMatchObject({
        status: 'failed',
        turnId: null,
        error: expect.stringContaining('请选择「按需确认」'),
      })
    })
    expect((await readPrompt)?.done).toBe(true)
    expect(refused.close).toHaveBeenCalledOnce()
    expect((await service.transcript(session.id, {}))?.turns).toEqual([])
    expect(provider.hasPendingTurnWork(session.id)).toBe(false)

    service.cancel(session.id, send.clientMessageId)
    await service.enqueue({
      ...send,
      input: [...send.input],
      clientMessageId: 'manual-startup',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
    })
    await vi.waitFor(() => expect(store.getOperation(session.id, 'manual-startup')?.status).toBe('completed'))
    expect(vi.mocked(query).mock.lastCall?.[0].options).toMatchObject({
      sessionId: session.id,
      permissionMode: 'default',
    })
    expect(vi.mocked(query).mock.lastCall?.[0].options?.resume).toBeUndefined()
  } finally {
    unsubscribe()
    await provider.stop()
    await service.close()
  }
})
