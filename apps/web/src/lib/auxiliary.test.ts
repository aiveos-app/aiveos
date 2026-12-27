import type { AgentItem } from '@aiveos/protocol'
import { describe, expect, it } from 'vitest'
import { extractSessionAuxiliary } from './auxiliary'

describe('extractSessionAuxiliary', () => {
  it('extracts AGY subagents, messages, swarm roster, background tasks, and schedules', () => {
    const items: AgentItem[] = [
      {
        kind: 'tool',
        id: 'sub-1',
        name: 'invoke_subagent',
        title: 'Codebase Researcher',
        status: 'done',
        input: { Role: 'Codebase Researcher', TypeName: 'research', Model: 'flash', Prompt: 'Scan routes' },
        output: '{"conversationId":"conv-sub-123456"}',
      },
      {
        kind: 'tool',
        id: 'msg-1',
        name: 'send_message',
        title: 'send_message',
        status: 'done',
        input: { Recipient: 'conv-sub-123456', Message: 'Focus on auth routes' },
      },
      {
        kind: 'tool',
        id: 'swarm-1',
        name: 'swarm',
        title: 'swarm',
        status: 'done',
        input: { action: 'title', title: '重构支付模块' },
      },
      {
        kind: 'tool',
        id: 'swarm-2',
        name: 'swarm',
        title: 'swarm',
        status: 'done',
        input: { action: 'add', name: 'backend', model: 'Gemini Neon', workspace: 'share', brief: '实现新网关' },
      },
      {
        kind: 'tool',
        id: 'task-1',
        name: 'manage_task',
        title: 'manage_task',
        status: 'done',
        input: { Action: 'status', TaskId: 'conv/task-99' },
        output: 'Task id: conv/task-99\nStatus: RUNNING\nLog: /tmp/task-99.log',
      },
      {
        kind: 'tool',
        id: 'sched-1',
        name: 'schedule',
        title: 'schedule',
        status: 'done',
        input: { CronExpression: '*/10 * * * *', Prompt: '检查 CI 状态', IsDaemon: true },
      },
    ]

    const aux = extractSessionAuxiliary(items)
    expect(aux.subagents).toHaveLength(1)
    expect(aux.subagents[0]).toMatchObject({
      name: 'Codebase Researcher',
      childThreadId: 'conv-sub-123456',
      model: 'flash',
    })
    expect(aux.subagents[0].messages).toHaveLength(1)
    expect(aux.subagents[0].messages[0].text).toBe('Focus on auth routes')

    expect(aux.swarm?.title).toBe('重构支付模块')
    expect(aux.swarm?.members).toHaveLength(1)
    expect(aux.swarm?.members[0]).toMatchObject({ name: 'backend', status: 'running', workspace: 'share' })

    expect(aux.tasks).toHaveLength(2)
    expect(aux.tasks[0]).toMatchObject({ id: 'conv/task-99', status: 'running', logPath: '/tmp/task-99.log' })
    expect(aux.tasks[1]).toMatchObject({ kind: 'schedule', cron: '*/10 * * * *' })
  })

  it('extracts Codex collab_agent and Claude Task subagents', () => {
    const items: AgentItem[] = [
      {
        kind: 'tool',
        id: 'codex-1',
        name: 'collab_agent',
        title: 'Inspect API',
        status: 'running',
        subagentType: 'spawn',
        input: {
          tool: 'spawn',
          receiverThreadIds: ['thread-child-001'],
          prompt: 'Audit API error codes',
          model: 'gpt-5-codex',
          agentsStates: { 'thread-child-001': { status: 'running', name: 'API Auditor' } },
        },
      },
      {
        kind: 'tool',
        id: 'claude-1',
        name: 'Task',
        title: 'Search tests',
        status: 'done',
        subagentType: 'Explore',
        childCount: 7,
        input: { description: 'Explore tests', prompt: 'Find flaky specs' },
        output: 'Found 2 flaky tests',
      },
    ]

    const aux = extractSessionAuxiliary(items)
    expect(aux.subagents).toHaveLength(2)
    expect(aux.subagents[0]).toMatchObject({
      id: 'thread-child-001',
      name: 'API Auditor',
      childThreadId: 'thread-child-001',
      status: 'running',
    })
    expect(aux.subagents[1]).toMatchObject({
      name: 'Explore tests',
      role: 'Explore',
      toolCount: 7,
      status: 'done',
    })
  })
})
