import { describe, expect, it } from 'vitest'
import type { AgentItem, SessionSummary, TranscriptTurn } from '@aiveos/protocol'
import { finalAnswerText, markdownFilename, sessionMarkdown, turnMarkdown } from './exportMarkdown'

const session: SessionSummary = {
  id: 'session-1',
  provider: 'claude',
  title: '测试 会话',
  preview: '',
  cwd: 'D:\\projects\\demo',
  status: 'idle',
  createdAt: Date.UTC(2026, 0, 1),
  updatedAt: Date.UTC(2026, 0, 2),
  needsAttention: false,
}

const user: AgentItem = { kind: 'message', id: 'u1', role: 'user', text: '修一下构建' }
const assistant: AgentItem = { kind: 'message', id: 'a1', role: 'assistant', text: '好的。' }
const command: AgentItem = {
  kind: 'command',
  id: 'c1',
  command: 'npm test',
  status: 'done',
  output: 'all green',
  exitCode: 0,
}
const change: AgentItem = {
  kind: 'fileChange',
  id: 'f1',
  status: 'done',
  changes: [{ path: 'src/a.ts', kind: 'update', diff: '@@ -1 +1 @@\n-old\n+new' }],
}

const turns: TranscriptTurn[] = [
  { id: 't1', status: 'completed', items: [user, assistant, command] },
  { id: 't2', status: 'completed', items: [change] },
]

describe('Markdown export', () => {
  it('renders a session header, every turn, and the item bodies', () => {
    const text = sessionMarkdown(session, turns)
    expect(text).toContain('# 测试 会话')
    expect(text).toContain('- 代理：Claude Code')
    expect(text).toContain('- 会话 ID：`session-1`')
    expect(text).toContain('## 第 1 轮')
    expect(text).toContain('## 第 2 轮')
    expect(text).toContain('**用户**')
    expect(text).toContain('修一下构建')
    expect(text).toContain('```sh\nnpm test\n```')
    expect(text).toContain('all green')
    expect(text).toContain('```diff')
  })

  it('uses a longer fence when the content itself contains backticks', () => {
    const tricky: AgentItem = { kind: 'command', id: 'c2', command: 'echo ```', status: 'done', output: '' }
    const text = sessionMarkdown(session, [{ id: 't', status: 'completed', items: [tricky] }])
    expect(text).toContain('````sh\necho ```\n````')
  })

  it('includes the active agent for each turn and the switch in a dialogue export', () => {
    const text = sessionMarkdown(
      session,
      [
        { id: 'a', status: 'completed', provider: 'claude', model: 'claude1', items: [user] },
        {
          id: 'b',
          status: 'completed',
          provider: 'codex',
          model: 'gpt-6',
          items: [
            {
              kind: 'agentSwitch',
              id: 'switch',
              from: { provider: 'claude', model: 'claude1' },
              to: { provider: 'codex', model: 'gpt-6' },
            },
            assistant,
          ],
        },
      ],
      'conversation',
    )
    expect(text).toContain('## 第 1 轮 · Claude Code · claude1')
    expect(text).toContain('> Claude Code · claude1 → Codex · gpt-6')
    expect(text).toContain('## 第 2 轮 · Codex · gpt-6')
  })

  it('exports a running turn using the stream buffer and its label', () => {
    const streaming: AgentItem = { kind: 'message', id: 'live', role: 'assistant', text: '' }
    const text = turnMarkdown(session, [streaming], '修一下构建', {
      live: { text: '正在处理…', channel: 'text', hasText: true },
    })
    expect(text).toContain('# 测试 会话 · 修一下构建')
    expect(text).toContain('正在处理…')
  })

  it('can export only the dialogue of a session or a turn', () => {
    const conversation = sessionMarkdown(session, turns, 'conversation')
    expect(conversation).toContain('修一下构建')
    expect(conversation).toContain('好的。')
    expect(conversation).not.toContain('npm test')
    expect(conversation).not.toContain('```diff')

    const reasoning: AgentItem = { kind: 'reasoning', id: 'r1', summary: ['内部推理'], content: [] }
    const turn = turnMarkdown(session, [user, reasoning, assistant], '本轮', {}, 'conversation')
    expect(turn).toContain('修一下构建')
    expect(turn).not.toContain('内部推理')
  })

  it('builds a filesystem-safe filename', () => {
    expect(markdownFilename('a/b:c*d?', 'turn')).toMatch(/^a b c d-turn-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.md$/)
    expect(markdownFilename('', 'turn')).toMatch(/^session-turn-/)
  })
})

describe('finalAnswerText', () => {
  const commentary: AgentItem = { ...assistant, id: 'status', phase: 'commentary' }
  const partial: AgentItem = { ...assistant, id: 'partial', phase: 'partial_answer' }
  const text = '    npm test\n\n**构建通过**\n'
  const final: AgentItem = { ...assistant, id: 'result', phase: 'final_answer', text }

  it('prefers the explicit final answer and preserves its Markdown exactly', () => {
    expect(finalAnswerText([user, commentary, command, partial, final, assistant, change])).toBe(text)
  })

  it('uses the last nonempty assistant message for providers without phases', () => {
    const reply: AgentItem = { ...assistant, id: 'reply', text }
    expect(finalAnswerText([user, assistant, command, reply, { ...assistant, id: 'empty', text: ' ' }])).toBe(text)
  })

  it('never substitutes a prompt, progress report or tool output for a missing answer', () => {
    expect(finalAnswerText([user, commentary, command, partial, change])).toBe('')
    expect(finalAnswerText([user, assistant, { ...final, text: '  ' }])).toBe('')
  })
})
