import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { expect, it, vi } from 'vitest'
import { ClaudeProvider } from './ClaudeProvider.js'

const prompts = vi.hoisted(() => [] as SDKUserMessage[])

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  // biome-ignore lint/correctness/useYield: The mock records one prompt and emits no SDK messages.
  query: vi.fn(async function* ({ prompt }: { prompt: AsyncIterable<SDKUserMessage> }) {
    for await (const message of prompt) {
      prompts.push(message)
      return
    }
  }),
}))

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
