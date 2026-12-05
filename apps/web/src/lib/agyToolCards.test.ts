import { describe, expect, it } from 'vitest'
import type { AgentItem } from '@aiveos/protocol'
import { groupTaskCalls, planUpdateSteps, taskRequest, taskResults, type ToolItem } from './agyToolCards'

function call(id: string, taskId: string, action = 'status'): ToolItem {
  return {
    kind: 'tool',
    id,
    name: 'manage_task',
    title: action,
    status: 'done',
    input: { Action: action, TaskId: taskId },
  }
}

describe('Antigravity tool presentation', () => {
  it('groups repeated queries by the full task ID without discarding other operations', () => {
    const first = call('1', 'session/task-79')
    const second = call('2', 'session/task-79')
    const other = call('3', 'other/task-79')
    const message: AgentItem = { kind: 'message', id: '4', role: 'assistant', text: 'Checking' }
    const kill = call('5', 'session/task-79', 'kill')
    const items = [first, other, message, second, kill]
    expect(groupTaskCalls(items)).toEqual([
      { item: other },
      { item: message },
      { item: second, taskCalls: [first, second] },
      { item: kill },
    ])
    expect(items).toHaveLength(5)
    expect(taskRequest(second)).toEqual({ action: 'status', taskId: 'session/task-79' })
  })

  it('leaves missing task status unknown and accepts future structured or text results', () => {
    expect(taskResults(undefined)).toEqual([])
    expect(taskResults('Task: session/task-79\nStatus: RUNNING\nLog: /example/task.log')).toEqual([
      { taskId: 'session/task-79', status: 'RUNNING', log: '/example/task.log' },
    ])
    expect(
      taskResults(JSON.stringify({ tasks: [{ taskId: 'task-79', status: 'DONE', logPath: '/example/task.log' }] })),
    ).toEqual([{ taskId: 'task-79', status: 'DONE', log: '/example/task.log' }])
  })

  it('renders the native step states without treating unknown states as completed', () => {
    expect(
      planUpdateSteps({
        steps: [
          { title: 'One', status: 'done' },
          { title: 'Two', status: 'in_progress' },
          { title: 'Three', status: 'pending' },
          { title: 'Four', status: 'unexpected' },
        ],
      }),
    ).toEqual([
      { step: 'One', status: 'completed' },
      { step: 'Two', status: 'inProgress' },
      { step: 'Three', status: 'pending' },
      { step: 'Four', status: 'unknown' },
    ])
    expect(planUpdateSteps({ steps: null })).toEqual([])
  })
})
