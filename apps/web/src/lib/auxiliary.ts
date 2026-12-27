import type { AgentItem, ItemStatus } from '@aiveos/protocol'
import { taskRequest, taskResults } from './agyToolCards'

export type SubagentStatus = 'running' | 'waiting' | 'done' | 'failed' | 'killed'

export interface SubagentMessage {
  id: string
  direction: 'to' | 'from'
  text: string
}

export interface SubagentRun {
  id: string
  name: string
  role: string
  providerHint: 'agy' | 'codex' | 'claude' | 'generic'
  status: SubagentStatus
  model?: string
  prompt?: string
  output?: string
  toolCount?: number
  childThreadId?: string
  messages: SubagentMessage[]
}

export interface SwarmMember {
  name: string
  status: SubagentStatus
  model?: string
  workspace?: string
  brief?: string
}

export interface SwarmTimelineEntry {
  id: string
  action: string
  target?: string
  summary: string
  status: ItemStatus
}

export interface SwarmOverview {
  title: string
  members: SwarmMember[]
  timeline: SwarmTimelineEntry[]
}

export interface SessionBackgroundTask {
  id: string
  kind: 'task' | 'schedule' | 'command'
  title: string
  status: SubagentStatus
  detail?: string
  logPath?: string
  cron?: string
}

export interface SessionAuxiliaryState {
  subagents: SubagentRun[]
  swarm: SwarmOverview | null
  tasks: SessionBackgroundTask[]
  runningSubagentCount: number
  runningTaskCount: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function mapItemStatus(status: ItemStatus): SubagentStatus {
  if (status === 'running') return 'running'
  if (status === 'done') return 'done'
  if (status === 'declined') return 'killed'
  return 'failed'
}

function mapRawStatus(status: string | undefined, fallback: SubagentStatus): SubagentStatus {
  if (!status) return fallback
  const lower = status.toLowerCase()
  if (['running', 'working', 'in_progress', 'inprogress', 'pending', 'queued'].includes(lower)) return 'running'
  if (['waiting', 'idle', 'paused', 'sleeping'].includes(lower)) return 'waiting'
  if (['done', 'completed', 'success', 'finished'].includes(lower)) return 'done'
  if (['killed', 'cancelled', 'canceled', 'terminated', 'stopped'].includes(lower)) return 'killed'
  if (['failed', 'error', 'errored'].includes(lower)) return 'failed'
  return fallback
}

function extractConversationId(text?: string): string | undefined {
  if (!text) return undefined
  const match =
    /"?conversationId"?\s*[:=]\s*"?([a-zA-Z0-9_-]{8,80})"?/i.exec(text) ??
    /conversation:\/\/([a-zA-Z0-9_-]{8,80})/i.exec(text)
  return match?.[1]
}

export function extractSessionAuxiliary(items: AgentItem[]): SessionAuxiliaryState {
  const subagentsById = new Map<string, SubagentRun>()
  const subagentByChildId = new Map<string, string>()
  const swarmMembers = new Map<string, SwarmMember>()
  const swarmTimeline: SwarmTimelineEntry[] = []
  let swarmTitle = ''
  const tasksById = new Map<string, SessionBackgroundTask>()

  const upsertSubagent = (run: SubagentRun) => {
    const existing = subagentsById.get(run.id)
    if (existing) {
      existing.status = run.status
      if (run.model) existing.model = run.model
      if (run.prompt) existing.prompt = run.prompt
      if (run.output) existing.output = run.output
      if (run.toolCount !== undefined) existing.toolCount = run.toolCount
      if (run.childThreadId) {
        existing.childThreadId = run.childThreadId
        subagentByChildId.set(run.childThreadId, existing.id)
      }
      return
    }
    subagentsById.set(run.id, run)
    if (run.childThreadId) subagentByChildId.set(run.childThreadId, run.id)
  }

  for (const item of items) {
    if (item.kind === 'command' && item.status === 'running') {
      tasksById.set(`cmd:${item.id}`, {
        id: `cmd:${item.id}`,
        kind: 'command',
        title: item.command || '运行中命令',
        status: 'running',
        detail: item.cwd ?? undefined,
      })
      continue
    }

    if (item.kind !== 'tool') continue
    const input = asRecord(item.input)

    // 1. AGY invoke_subagent
    if (item.name === 'invoke_subagent') {
      const role = asString(input?.Role) ?? asString(input?.TypeName) ?? item.title ?? '子代理'
      const childId = extractConversationId(item.output)
      upsertSubagent({
        id: childId ?? item.id,
        name: role,
        role: asString(input?.TypeName) ?? role,
        providerHint: 'agy',
        status: mapItemStatus(item.status),
        model: asString(input?.Model),
        prompt: asString(input?.Prompt),
        output: asString(item.output),
        childThreadId: childId,
        messages: [],
      })
      continue
    }

    // 2. AGY manage_subagents
    if (item.name === 'manage_subagents') {
      const action = asString(input?.Action)
      if (action === 'kill' && Array.isArray(input?.ConversationIds)) {
        for (const id of input.ConversationIds) {
          if (typeof id !== 'string') continue
          const targetId = subagentByChildId.get(id) ?? id
          const target = subagentsById.get(targetId)
          if (target) target.status = 'killed'
        }
      } else if (action === 'kill_all') {
        for (const run of subagentsById.values()) {
          if (run.providerHint === 'agy') run.status = 'killed'
        }
      }
      continue
    }

    // 3. AGY send_message -> attach to subagent or swarm timeline
    if (item.name === 'send_message') {
      const recipient = asString(input?.Recipient)
      const message = asString(input?.Message)
      if (recipient && message) {
        const mappedId = subagentByChildId.get(recipient) ?? recipient
        const target = subagentsById.get(mappedId)
        if (target) {
          target.messages.push({ id: item.id, direction: 'to', text: message })
        }
        if (swarmMembers.size > 0 || swarmTitle) {
          swarmTimeline.push({
            id: item.id,
            action: 'message',
            target: target?.name ?? recipient,
            summary: message.slice(0, 140),
            status: item.status,
          })
        }
      }
      continue
    }

    // 4. AGY swarm
    if (item.name === 'swarm') {
      const action = asString(input?.action) ?? 'status'
      if (action === 'title') {
        swarmTitle = asString(input?.title) ?? swarmTitle
      } else if (action === 'add') {
        const baseName = asString(input?.name) ?? 'worker'
        const count = typeof input?.n === 'number' && input.n > 1 ? input.n : 1
        const tasksArr = Array.isArray(input?.tasks) ? input.tasks : null
        const names = tasksArr
          ? tasksArr.map((_, idx) => `${baseName}-${idx + 1}`)
          : count > 1
            ? Array.from({ length: count }, (_, idx) => `${baseName}-${idx + 1}`)
            : [baseName]
        for (const memberName of names) {
          swarmMembers.set(memberName, {
            name: memberName,
            status: item.status === 'failed' ? 'failed' : 'running',
            model: asString(input?.model),
            workspace: asString(input?.workspace),
            brief: asString(input?.brief),
          })
        }
        swarmTimeline.push({
          id: item.id,
          action: 'add',
          target: names.join(', '),
          summary: asString(input?.brief)?.slice(0, 140) ?? `添加成员 ${names.join(', ')}`,
          status: item.status,
        })
      } else if (action === 'kill') {
        const name = asString(input?.name)
        const targetMember = name ? swarmMembers.get(name) : undefined
        if (targetMember) targetMember.status = 'killed'
        swarmTimeline.push({
          id: item.id,
          action: 'kill',
          target: name,
          summary: `结束成员 ${name ?? ''}`.trim(),
          status: item.status,
        })
      } else if (action === 'model') {
        const name = asString(input?.name)
        const model = asString(input?.model)
        const targetMember = name ? swarmMembers.get(name) : undefined
        if (targetMember && model) targetMember.model = model
        swarmTimeline.push({
          id: item.id,
          action: 'model',
          target: name,
          summary: `切换模型为 ${model ?? ''}`.trim(),
          status: item.status,
        })
      } else {
        swarmTimeline.push({
          id: item.id,
          action,
          summary: asString(item.output)?.slice(0, 140) ?? `检查协作状态 (${action})`,
          status: item.status,
        })
      }
      continue
    }

    // 5. Codex collab_agent / subagent_activity
    if (item.name === 'collab_agent') {
      const receiverIds = Array.isArray(input?.receiverThreadIds)
        ? input.receiverThreadIds.filter((v): v is string => typeof v === 'string')
        : []
      const states = asRecord(input?.agentsStates) ?? {}
      const targets = receiverIds.length > 0 ? receiverIds : [item.id]
      for (const tid of targets) {
        const agentState = asRecord(states[tid])
        const statusStr = asString(agentState?.status) ?? asString(agentState?.state)
        const name = asString(agentState?.name) ?? (tid === item.id ? item.title : `Agent ${tid.slice(0, 8)}`)
        upsertSubagent({
          id: tid,
          name,
          role: asString(input?.tool) ?? item.subagentType ?? 'collab',
          providerHint: 'codex',
          status: mapRawStatus(statusStr, mapItemStatus(item.status)),
          model: asString(input?.model),
          prompt: asString(input?.prompt),
          output: asString(agentState?.message) ?? asString(item.output),
          childThreadId: tid === item.id ? undefined : tid,
          messages: [],
        })
      }
      continue
    }

    if (item.name === 'subagent_activity') {
      const tid = asString(input?.agentThreadId) ?? item.id
      upsertSubagent({
        id: tid,
        name: asString(input?.agentPath) ?? `Subagent ${tid.slice(0, 8)}`,
        role: asString(input?.kind) ?? 'subagent',
        providerHint: 'codex',
        status: 'done',
        model: asString(input?.model),
        childThreadId: asString(input?.agentThreadId),
        messages: [],
      })
      continue
    }

    // 6. Claude Task / Agent subagents
    if (item.subagentType || item.name === 'Task' || item.name === 'Agent') {
      upsertSubagent({
        id: item.id,
        name: asString(input?.description) ?? item.title ?? item.name,
        role: item.subagentType ?? asString(input?.subagent_type) ?? item.name,
        providerHint: 'claude',
        status: mapItemStatus(item.status),
        model: asString(input?.model),
        prompt: asString(input?.prompt),
        output: asString(item.output),
        toolCount: item.childCount,
        messages: [],
      })
      continue
    }

    // 7. AGY manage_task background tasks
    if (item.name === 'manage_task') {
      const req = taskRequest(item)
      const results = taskResults(item.output)
      if (results.length > 0) {
        for (const res of results) {
          const id = res.taskId ?? req.taskId ?? item.id
          tasksById.set(id, {
            id,
            kind: 'task',
            title: id.split('/').at(-1) || id,
            status: mapRawStatus(res.status, mapItemStatus(item.status)),
            detail: req.action ? `操作：${req.action}` : undefined,
            logPath: res.log,
          })
        }
      } else if (req.taskId) {
        const prev = tasksById.get(req.taskId)
        tasksById.set(req.taskId, {
          id: req.taskId,
          kind: 'task',
          title: prev?.title ?? (req.taskId.split('/').at(-1) || req.taskId),
          status: req.action === 'kill' ? 'killed' : (prev?.status ?? mapItemStatus(item.status)),
          detail: req.action ? `操作：${req.action}` : prev?.detail,
          logPath: prev?.logPath,
        })
      }
      continue
    }

    // 8. AGY schedule cron / timers
    if (item.name === 'schedule') {
      const cron = asString(input?.CronExpression)
      const seconds = typeof input?.DurationSeconds === 'number' ? input.DurationSeconds : undefined
      const prompt = asString(input?.Prompt) ?? item.title ?? '定时任务'
      tasksById.set(`schedule:${item.id}`, {
        id: `schedule:${item.id}`,
        kind: 'schedule',
        title: prompt.slice(0, 64),
        status: mapItemStatus(item.status),
        cron: cron ?? (seconds ? `${seconds}s 一次性定时` : undefined),
        detail: input?.IsDaemon === true ? '常驻后台计划' : undefined,
      })
    }
  }

  const subagents = [...subagentsById.values()]
  const tasks = [...tasksById.values()]
  const swarm: SwarmOverview | null =
    swarmTitle || swarmMembers.size > 0 || swarmTimeline.length > 0
      ? {
          title: swarmTitle || 'Swarm 多代理协作',
          members: [...swarmMembers.values()],
          timeline: swarmTimeline,
        }
      : null

  return {
    subagents,
    swarm,
    tasks,
    runningSubagentCount:
      subagents.filter((s) => s.status === 'running').length +
      (swarm ? swarm.members.filter((m) => m.status === 'running').length : 0),
    runningTaskCount: tasks.filter((t) => t.status === 'running').length,
  }
}
