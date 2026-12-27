import { BookOpen, List, Settings2, Sparkles } from 'lucide-react'
import { ApiError, requestHub } from '../../lib/api'
import { memoryPageSize } from '../MemoryRecordUI'

export type Collection<T> = { items: T[] | null; total?: number }

export type Summary = {
  id: string
  title: string
  summary: string
  type: string
  status?: string
  scope?: { kind: string; project_id?: string }
  confidence?: number
}

export type Memory = Summary & {
  status: string
  version: number
  content: string
  evidence?: Array<{ id: string; kind: string; reference: string; summary?: string }>
  relations?: Array<{ kind: string; target_id: string }>
  applicability?: Record<string, string>
}

export type MemorySearchPage = { hits: Summary[] | null; degraded?: string[]; has_more?: boolean; total?: number }
export type Revision = { version: number; reason: string; created_at: string; snapshot: Memory }
export type Job = { id: string; type: string; status: string; attempt: number; error?: string }
export type Skill = { id: string; name: string; latest_version: number; published_version: number }
export type SkillVersion = {
  version: number
  digest: string
  status: string
  files: Record<string, string>
  sources: Array<{ memory_id: string; version: number }>
  evaluations?: Array<{ id: string; reference: string; environment: string; passed: boolean }>
}

export type Outbox = {
  enabled: boolean
  lessons?: boolean
  outbox?: {
    queued: number
    capacity: number
    dropped: number
    unavailable: boolean
    lastCapturedAt?: number
    lastDeliveredAt?: number
    lastRecallAt?: number
    oldestQueuedAt?: number
    retrying?: number
    damagedFiles?: number
  }
}

export type ServiceStatus = {
  status?: string
  llm?: string
  automatic_learning?: boolean
  learning?: {
    pending: number
    retrying: number
    failed: number
    last_completed_at?: string
    last_attempt_at?: string
  }
}

export type Availability = { enabled: boolean; defaultRunner: string; setup?: boolean }
export type MasterSetting = { enabled: boolean }
export type Page = 'observations' | 'memories' | 'skills' | 'settings'
export type KnowledgeScope = 'project' | 'user'

export const allProjects = '*'
export const knowledgeStatuses = ['active', 'candidate', 'stale', 'superseded', 'archived', 'rejected'] as const
export const knowledgeFiltersKey = 'aiveos.memoryExperienceFilters'

export type KnowledgeFilters = {
  scope: KnowledgeScope
  project: string
  status: string
}

export const defaultKnowledgeFilters: KnowledgeFilters = { scope: 'project', project: allProjects, status: 'all' }

export function readKnowledgeFilters(): KnowledgeFilters {
  try {
    const saved = JSON.parse(localStorage.getItem(knowledgeFiltersKey) ?? 'null') as Partial<KnowledgeFilters> | null
    return {
      scope: saved?.scope === 'user' ? 'user' : 'project',
      project: typeof saved?.project === 'string' && saved.project ? saved.project : allProjects,
      status: knowledgeStatuses.find((status) => status === saved?.status) ?? 'all',
    }
  } catch {
    return defaultKnowledgeFilters
  }
}

export const pages = [
  { id: 'observations', label: '会话记录', icon: List },
  { id: 'memories', label: '经验', icon: BookOpen },
  { id: 'skills', label: '技能', icon: Sparkles },
  { id: 'settings', label: '设置', icon: Settings2 },
] as const

export type Recall = {
  estimated_tokens: number
  token_budget: number
  degraded?: string[]
  preferences: Summary[]
  knowledge: Summary[]
  lessons: Summary[]
  procedures: Summary[]
}

export type SearchResultState = {
  selection: string
  query: string
  index: number
  hits: Summary[]
  hasNext: boolean
  total?: number
}

export type SelectedSkillState = {
  skill: Skill
  current: SkillVersion
  baseline?: SkillVersion
}

export const states: Record<string, string> = {
  active: '生效',
  candidate: '待审核',
  stale: '待验证',
  superseded: '已替代',
  archived: '已归档',
  rejected: '已拒绝',
  queued: '排队中',
  running: '执行中',
  retry: '待重试',
  failed: '失败',
  canceled: '已取消',
  succeeded: '已完成',
  approved: '已批准',
  published: '已发布',
}

export const operation = (path: string) => `/api/memory/${path}`
export const read = <T>(path: string, signal?: AbortSignal) => requestHub<T>(operation(path), { signal })
export const mutate = <T>(path: string, value: unknown, method = 'POST') =>
  requestHub<T>(operation(path), { method, body: JSON.stringify(value) })

export async function readAll<T extends { id: string }>(
  path: string,
  signal: AbortSignal,
  filters: Record<string, string> = {},
) {
  const limit = 100
  const results = new Map<string, T>()
  for (let offset = 0; ; offset += limit) {
    const query = new URLSearchParams({ ...filters, limit: String(limit), offset: String(offset) })
    const { items } = await read<Collection<T>>(`${path}?${query}`, signal)
    for (const item of items ?? []) results.set(item.id, item)
    if (!items || items.length < limit) return [...results.values()]
  }
}

export const listRoute = (
  name: string,
  project: string,
  index: number,
  status?: string,
  kind: KnowledgeScope = 'project',
) =>
  `${name}?${new URLSearchParams({
    kind,
    ...(kind === 'project' && project ? { project_id: project } : {}),
    limit: String(memoryPageSize + 1),
    offset: String(index * memoryPageSize),
    ...(status ? { status } : {}),
  })}`

export const scope = (project_id: string) => ({ kind: 'project', project_id })
export const input = (form: FormData, key: string) => String(form.get(key) ?? '').trim()

export function knowledgeState(status: string) {
  return status === 'candidate' ? '继续学习' : (states[status] ?? status)
}

export function confidenceLabel(confidence?: number) {
  if (confidence === undefined || !Number.isFinite(confidence) || confidence < 0) return ''
  return `置信度 ${Math.round(confidence * 100)}%`
}

export function knowledgeScopeLabel(item: Summary, fallback: KnowledgeScope) {
  if ((item.scope?.kind ?? fallback) === 'project') return '项目'
  return item.type === 'preference' ? '个人偏好' : '跨项目'
}

const memoryErrors: Record<string, string> = {
  memory_disabled: '请开启记忆总开关后再试。',
  memory_directory_disabled: '请在工作目录列表中开启该目录的记忆。',
  memory_import_unavailable: '暂时无法读取会话，请确认该目录的记忆已开启。',
  memory_project_unbound: '请选择该会话所在目录对应的记忆项目。',
  memory_runtime_unavailable: '暂时无法连接记忆服务，请稍后重试。',
  memory_session_not_found: '找不到这个会话，请核对执行机、Agent 和会话 ID。',
  runner_offline: '执行机已离线，重新连接后再试。',
}

export function memoryErrorMessage(error: Error) {
  if (!(error instanceof ApiError)) return error.message
  if (error.code && memoryErrors[error.code]) return memoryErrors[error.code]
  if (error.status === 401) return '请重新登录后再试。'
  if (error.status === 409) return '数据已变化或与现有设置冲突，请刷新后重试。'
  if (error.status === 426) return '升级 AiveMemory 后即可按目录管理记忆。'
  if (error.status >= 500) return '记忆服务暂时无法完成操作，请稍后重试。'
  return '操作未完成，请检查填写内容后重试。'
}

export const multiline = 'min-h-24 rounded-md border border-input bg-background px-2 py-1 text-sm'
export const plain = 'whitespace-pre-wrap break-words rounded bg-muted/50 p-2 text-xs'
