import type { AgentItem, PlanStep } from '@aiveos/protocol'

export type ToolItem = Extract<AgentItem, { kind: 'tool' }>

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function field(value: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const text = value[key]
    if (typeof text === 'string' && text.trim()) return text.trim()
  }
}

export function taskRequest(item: ToolItem) {
  const input = record(item.input)
  return {
    action: field(input, 'Action', 'action')?.toLowerCase(),
    taskId: field(input, 'TaskId', 'taskId', 'task_id'),
  }
}

export interface TaskResult {
  taskId?: string
  status?: string
  log?: string
}

function structuredTask(value: unknown): TaskResult {
  const data = record(value)
  return {
    taskId: field(data, 'Task', 'TaskId', 'taskId', 'task_id', 'id'),
    status: field(data, 'Status', 'status', 'taskStatus', 'task_status'),
    log: field(data, 'Log', 'log', 'logPath', 'log_path'),
  }
}

export function taskResults(output?: string): TaskResult[] {
  if (!output?.trim()) return []
  try {
    const value: unknown = JSON.parse(output)
    const data = record(value)
    const tasks = Array.isArray(value)
      ? value
      : Array.isArray(data.tasks)
        ? data.tasks
        : [data.task && typeof data.task === 'object' ? data.task : value]
    const results = tasks.map(structuredTask).filter((task) => task.taskId || task.status || task.log)
    if (results.length) return results
  } catch {
    // AGY's native status report is plain text.
  }
  const results: TaskResult[] = []
  let current: TaskResult = {}
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(Task(?:Id| ID)?|Status|Log):\s*(.+)\s*$/i.exec(line)
    if (!match) continue
    const value = match[2].trim()
    switch (match[1].toLowerCase()) {
      case 'status':
        current.status = value
        break
      case 'log':
        current.log = value
        break
      default:
        if (current.taskId || current.status || current.log) {
          results.push(current)
          current = {}
        }
        current.taskId = value
    }
  }
  if (current.taskId || current.status || current.log) results.push(current)
  return results
}

export type PlanUpdateStep = { step: string; status: PlanStep['status'] | 'unknown' }

export function planUpdateSteps(input: unknown): PlanUpdateStep[] {
  const steps = record(input).steps
  if (!Array.isArray(steps)) return []
  return steps.flatMap<PlanUpdateStep>((value) => {
    const data = record(value)
    const step = field(data, 'title', 'step', 'content')
    if (!step) return []
    const status = field(data, 'status')?.toLowerCase()
    if (status === 'done' || status === 'completed') return [{ step, status: 'completed' as const }]
    if (status === 'in_progress' || status === 'inprogress' || status === 'running')
      return [{ step, status: 'inProgress' as const }]
    if (status === 'pending') return [{ step, status: 'pending' as const }]
    return [{ step, status: 'unknown' as const }]
  })
}

function statusTaskId(item: AgentItem): string | undefined {
  if (item.kind !== 'tool' || item.name !== 'manage_task') return undefined
  const { action, taskId } = taskRequest(item)
  return action === 'status' ? taskId : undefined
}

/** Aggregate repeated status queries within a turn while retaining each call for details and export. */
export function groupTaskCalls(items: AgentItem[]): { item: AgentItem; taskCalls?: ToolItem[] }[] {
  const byTask = new Map<string, ToolItem[]>()
  for (const item of items) {
    const id = statusTaskId(item)
    if (id && item.kind === 'tool') {
      const calls = byTask.get(id) ?? []
      calls.push(item)
      byTask.set(id, calls)
    }
  }
  return items.flatMap((item) => {
    const id = statusTaskId(item)
    const taskCalls = id ? byTask.get(id) : undefined
    if (!taskCalls || taskCalls.length === 1) return [{ item }]
    return taskCalls.at(-1) === item ? [{ item, taskCalls }] : []
  })
}
