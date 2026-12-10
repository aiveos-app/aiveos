import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowRight,
  BookOpen,
  Brain,
  ChevronRight,
  CircleAlert,
  List,
  PanelTopOpen,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  X,
} from 'lucide-react'
import type { MemoryDirectory, MemoryImportResult, MemoryProject } from '@aiveos/protocol'
import { Tabs } from 'radix-ui'
import { ApiError, requestHub } from '../lib/api'
import { formatDateTime } from '../lib/format'
import MemoryObservations from './MemoryObservations'
import {
  MemoryDetailTitle,
  MemoryDisclosure,
  MemoryEmpty,
  MemoryPagination,
  MemoryReview,
  MemoryStatus,
  memoryPageCount,
  memoryPageSize,
  memoryTitle,
  memoryReferenceHref,
  memoryTypeLabel,
} from './MemoryRecordUI'
import {
  formatProviderName,
  MemoryDirectoryList,
  MemoryMasterSwitch,
  MemoryProviderField,
} from './MemorySettingsFields'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

type Collection<T> = { items: T[] | null; total?: number }
type Summary = {
  id: string
  title: string
  summary: string
  type: string
  status?: string
  scope?: { kind: string; project_id?: string }
  confidence?: number
}
type Memory = Summary & {
  status: string
  version: number
  content: string
  evidence?: Array<{ id: string; kind: string; reference: string; summary?: string }>
  relations?: Array<{ kind: string; target_id: string }>
  applicability?: Record<string, string>
}
type MemorySearchPage = { hits: Summary[] | null; degraded?: string[]; has_more?: boolean; total?: number }
type Revision = { version: number; reason: string; created_at: string; snapshot: Memory }
type Job = { id: string; type: string; status: string; attempt: number; error?: string }
type Skill = { id: string; name: string; latest_version: number; published_version: number }
type SkillVersion = {
  version: number
  digest: string
  status: string
  files: Record<string, string>
  sources: Array<{ memory_id: string; version: number }>
  evaluations?: Array<{ id: string; reference: string; environment: string; passed: boolean }>
}
type Outbox = {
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
type ServiceStatus = {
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
type Availability = { enabled: boolean; defaultRunner: string; setup?: boolean }
type MasterSetting = { enabled: boolean }
type Page = 'observations' | 'memories' | 'skills' | 'settings'
type KnowledgeScope = 'project' | 'user'
const allProjects = '*'
const knowledgeStatuses = ['active', 'candidate', 'stale', 'superseded', 'archived', 'rejected'] as const
const knowledgeFiltersKey = 'aiveos.memoryExperienceFilters'
type KnowledgeFilters = {
  scope: KnowledgeScope
  project: string
  status: string
}
const defaultKnowledgeFilters: KnowledgeFilters = { scope: 'project', project: allProjects, status: 'all' }

function readKnowledgeFilters(): KnowledgeFilters {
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

const pages = [
  { id: 'observations', label: '会话记录', icon: List },
  { id: 'memories', label: '经验', icon: BookOpen },
  { id: 'skills', label: '技能', icon: Sparkles },
  { id: 'settings', label: '设置', icon: Settings2 },
] as const
type Recall = {
  estimated_tokens: number
  token_budget: number
  degraded?: string[]
  preferences: Summary[]
  knowledge: Summary[]
  lessons: Summary[]
  procedures: Summary[]
}

const states: Record<string, string> = {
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
const operation = (path: string) => `/api/memory/${path}`
const read = <T,>(path: string, signal?: AbortSignal) => requestHub<T>(operation(path), { signal })
const mutate = <T,>(path: string, value: unknown, method = 'POST') =>
  requestHub<T>(operation(path), { method, body: JSON.stringify(value) })
async function readAll<T extends { id: string }>(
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
const listRoute = (name: string, project: string, index: number, status?: string, kind: KnowledgeScope = 'project') =>
  `${name}?${new URLSearchParams({
    kind,
    ...(kind === 'project' && project ? { project_id: project } : {}),
    limit: String(memoryPageSize + 1),
    offset: String(index * memoryPageSize),
    ...(status ? { status } : {}),
  })}`
const scope = (project_id: string) => ({ kind: 'project', project_id })
const input = (form: FormData, key: string) => String(form.get(key) ?? '').trim()

function knowledgeState(status: string) {
  return status === 'candidate' ? '继续学习' : (states[status] ?? status)
}

function confidenceLabel(confidence?: number) {
  if (confidence === undefined || !Number.isFinite(confidence) || confidence < 0) return ''
  return `置信度 ${Math.round(confidence * 100)}%`
}

function knowledgeScopeLabel(item: Summary, fallback: KnowledgeScope) {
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

function memoryErrorMessage(error: Error) {
  if (!(error instanceof ApiError)) return error.message
  if (error.code && memoryErrors[error.code]) return memoryErrors[error.code]
  if (error.status === 401) return '请重新登录后再试。'
  if (error.status === 409) return '数据已变化或与现有设置冲突，请刷新后重试。'
  if (error.status === 426) return '升级 AiveMemory 后即可按目录管理记忆。'
  if (error.status >= 500) return '记忆服务暂时无法完成操作，请稍后重试。'
  return '操作未完成，请检查填写内容后重试。'
}

function useMemoryList<T>(
  route: string | undefined,
  refresh: number,
  index: number,
  setIndex: (index: number) => void,
) {
  const [result, setResult] = useState<{
    route: string
    items: T[]
    hasNext: boolean
    total?: number
    error?: string
  }>()
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh rereads the current page after mutations.
  useEffect(() => {
    if (!route) return
    const abort = new AbortController()
    void read<Collection<T>>(route, abort.signal)
      .then(({ items, total }) => {
        if (abort.signal.aborted) return
        if (total !== undefined && index >= memoryPageCount(total) && index > 0) {
          setIndex(Math.max(0, memoryPageCount(total) - 1))
          return
        }
        setResult({
          route,
          items: items?.slice(0, memoryPageSize) ?? [],
          hasNext: (items?.length ?? 0) > memoryPageSize,
          total,
        })
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) setResult({ route, items: [], hasNext: false, error: memoryErrorMessage(err) })
      })
    return () => abort.abort()
  }, [route, refresh, index, setIndex])
  return route && result?.route === route ? result : undefined
}

function MemoryListStatus({ text }: { text: string }) {
  return (
    <p role="status" className="px-3 py-5 text-center text-sm text-muted-foreground">
      {text}
    </p>
  )
}

function Form({ action, children }: { action: (data: FormData) => void; children: ReactNode }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    action(new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter))
  }
  return (
    <form className="grid gap-2" onSubmit={submit}>
      {children}
    </form>
  )
}

const multiline = 'min-h-24 rounded-md border border-input bg-background px-2 py-1 text-sm'
const plain = 'whitespace-pre-wrap break-words rounded bg-muted/50 p-2 text-xs'

export default function MemoryCenter({
  runnerId,
  runnerName,
  active,
}: {
  runnerId: string
  runnerName?: string
  active: boolean
}) {
  const tokenInputId = useId()
  const recordListId = useId()
  const projectInputId = useId()
  const [availability, setAvailability] = useState<Availability>()
  const [masterEnabled, setMasterEnabled] = useState<boolean>()
  const [masterLoadError, setMasterLoadError] = useState('')
  const [masterSaveError, setMasterSaveError] = useState('')
  const [savingMaster, setSavingMaster] = useState(false)
  const [page, setPage] = useState<Page>('observations')
  const [knowledgeFilters, setKnowledgeFilters] = useState(readKnowledgeFilters)
  const { scope: knowledgeScope, status: state } = knowledgeFilters
  const [projectList, setProjectList] = useState<MemoryProject[]>()
  const projects = projectList ?? []
  const [project, setProject] = useState('')
  const knowledgeProject =
    !projectList || projectList.some((item) => item.id === knowledgeFilters.project)
      ? knowledgeFilters.project
      : allProjects
  const [directoryList, setDirectoryList] = useState<{ runner: string; items?: MemoryDirectory[]; error?: string }>()
  const [savingDirectory, setSavingDirectory] = useState<string>()
  const [directoryError, setDirectoryError] = useState<{ runner: string; message: string }>()
  const [installation, setInstallation] = useState<{ installed: boolean; version?: number }>()
  const [status, setStatus] = useState<ServiceStatus>()
  const [runnerOutbox, setRunnerOutbox] = useState<{ runner: string; status: Outbox | null }>()
  const [memoryIndex, setMemoryIndex] = useState(0)
  const [skillIndex, setSkillIndex] = useState(0)
  const [jobIndex, setJobIndex] = useState(0)
  const [skillTargetsOpen, setSkillTargetsOpen] = useState(false)
  const [skillTargets, setSkillTargets] = useState<{ project: string; items: Skill[] }>()
  const [memory, setMemory] = useState<Memory>()
  const [revision, setRevision] = useState<Revision[]>([])
  const [selectedSkill, setSelectedSkill] = useState<{ skill: Skill; current: SkillVersion; baseline?: SkillVersion }>()
  const [searchResult, setSearchResult] = useState<{
    selection: string
    query: string
    index: number
    hits: Summary[]
    hasNext: boolean
    total?: number
  }>()
  const knowledgeSelection = knowledgeScope === 'user' ? 'user' : `project:${knowledgeProject}`
  const currentKnowledgeScope =
    knowledgeScope === 'user'
      ? { kind: 'user' }
      : knowledgeProject === allProjects
        ? undefined
        : scope(knowledgeProject)
  const activeSearch = searchResult?.selection === knowledgeSelection ? searchResult : undefined
  const [recall, setRecall] = useState<Recall>()
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const enabled = availability?.enabled
  const runner = runnerId || availability?.defaultRunner || 'local'
  const outbox = runnerOutbox?.runner === runner ? runnerOutbox.status : undefined
  const directories = directoryList?.runner === runner ? directoryList : undefined
  const listEnabled = active && enabled && project
  const memoryList = useMemoryList<Summary>(
    active && enabled && page === 'memories' && !activeSearch
      ? listRoute(
          'memories',
          knowledgeProject === allProjects ? '' : knowledgeProject,
          memoryIndex,
          state === 'all' ? undefined : state,
          knowledgeScope,
        )
      : undefined,
    refresh,
    memoryIndex,
    setMemoryIndex,
  )
  const skillList = useMemoryList<Skill>(
    listEnabled && page === 'skills' ? listRoute('skills', project, skillIndex) : undefined,
    refresh,
    skillIndex,
    setSkillIndex,
  )
  const jobList = useMemoryList<Job>(
    listEnabled && page === 'settings' ? listRoute('jobs', project, jobIndex) : undefined,
    refresh,
    jobIndex,
    setJobIndex,
  )
  const visibleRecords = activeSearch?.hits ?? memoryList?.items ?? []
  const visibleIndex = activeSearch?.index ?? memoryIndex
  const hasMoreRecords = activeSearch?.hasNext ?? memoryList?.hasNext ?? false
  const skills = skillList?.items ?? []
  const jobs = jobList?.items ?? []

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload available revision targets after a skill mutation.
  useEffect(() => {
    if (!listEnabled || page !== 'skills' || !skillTargetsOpen) return
    const abort = new AbortController()
    void readAll<Skill>('skills', abort.signal, { kind: 'project', project_id: project })
      .then((items) => {
        if (!abort.signal.aborted) setSkillTargets({ project, items })
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) setError(memoryErrorMessage(err))
      })
    return () => abort.abort()
  }, [listEnabled, page, project, refresh, skillTargetsOpen])

  // biome-ignore lint/correctness/useExhaustiveDependencies: The refresh action reruns the availability check.
  useEffect(() => {
    if (!active) return
    const abort = new AbortController()
    read<Availability>('availability', abort.signal)
      .then((result) => {
        if (!abort.signal.aborted) setAvailability(result)
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setAvailability({ enabled: false, defaultRunner: 'local' })
          setError('暂时无法读取记忆服务。')
        }
      })
    return () => abort.abort()
  }, [active, refresh])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh rereads the Hub preference.
  useEffect(() => {
    if (!enabled || !active || savingMaster) return
    const abort = new AbortController()
    read<MasterSetting>('enabled', abort.signal)
      .then(({ enabled: current }) => {
        if (abort.signal.aborted) return
        setMasterEnabled(current)
        setMasterLoadError('')
      })
      .catch((err: Error) => {
        if (abort.signal.aborted) return
        setMasterEnabled(undefined)
        setMasterLoadError(memoryErrorMessage(err))
      })
    return () => abort.abort()
  }, [active, enabled, refresh, savingMaster])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Page changes and refresh can reveal newly discovered projects.
  useEffect(() => {
    if (!enabled || !active) return
    const abort = new AbortController()
    readAll<MemoryProject>('projects', abort.signal)
      .then((items) => {
        if (abort.signal.aborted) return
        setProjectList(items)
        setProject((id) => (items.some((entry) => entry.id === id) ? id : (items[0]?.id ?? '')))
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) {
          setProjectList((previous) => previous ?? [])
          setError(memoryErrorMessage(err))
        }
      })
    return () => abort.abort()
  }, [active, enabled, page, refresh])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Page changes and refresh can reveal newly discovered directories.
  useEffect(() => {
    if (!enabled || !active || savingDirectory) return
    const abort = new AbortController()
    readAll<MemoryDirectory>('project-directories', abort.signal, { runner_id: runner })
      .then((items) => {
        if (!abort.signal.aborted)
          setDirectoryList({ runner, items: items.filter((entry) => entry.runner_id === runner) })
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) setDirectoryList({ runner, error: memoryErrorMessage(err) })
      })
    return () => abort.abort()
  }, [active, enabled, page, refresh, runner, savingDirectory])

  // biome-ignore lint/correctness/useExhaustiveDependencies: A refresh generation restarts the status read.
  useEffect(() => {
    if (!enabled || !active || page !== 'settings') return
    const abort = new AbortController()
    async function check() {
      const status = await read<Outbox>(`outbox/${encodeURIComponent(runner)}`, abort.signal).catch(() => null)
      if (!abort.signal.aborted) setRunnerOutbox({ runner, status })
    }
    void check()
    const timer = window.setInterval(() => {
      if (!document.hidden) void check()
    }, 15_000)
    return () => {
      abort.abort()
      window.clearInterval(timer)
    }
  }, [active, enabled, page, refresh, runner])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh updates service diagnostics.
  useEffect(() => {
    if (!enabled || !active || page !== 'settings') return
    const abort = new AbortController()
    const check = () => {
      void read<ServiceStatus>('status', abort.signal)
        .then((result) => {
          if (!abort.signal.aborted) setStatus(result)
        })
        .catch(() => {
          if (!abort.signal.aborted) setStatus(undefined)
        })
    }
    check()
    const timer = window.setInterval(() => {
      if (!document.hidden) check()
    }, 15_000)
    return () => {
      abort.abort()
      window.clearInterval(timer)
    }
  }, [active, enabled, page, refresh])

  const run = (action: () => Promise<void>, reload = false) => {
    setBusy(true)
    setError('')
    setNotice('')
    void action()
      .then(() => {
        if (reload) setRefresh((v) => v + 1)
      })
      .catch((err: Error) => setError(memoryErrorMessage(err)))
      .finally(() => setBusy(false))
  }

  async function toggleMaster() {
    if (masterEnabled === undefined || savingMaster) return
    setSavingMaster(true)
    setMasterSaveError('')
    try {
      const { enabled: current } = await mutate<MasterSetting>('enabled', { enabled: !masterEnabled }, 'PATCH')
      setMasterEnabled(current)
      setRefresh((value) => value + 1)
    } catch (err) {
      setMasterSaveError(err instanceof Error ? memoryErrorMessage(err) : '暂时无法保存，请重试。')
    } finally {
      setSavingMaster(false)
    }
  }

  async function toggleDirectory(directory: MemoryDirectory) {
    if (savingDirectory) return
    setSavingDirectory(directory.id)
    setDirectoryError(undefined)
    try {
      const updated = await mutate<MemoryDirectory>(
        `project-directories/${encodeURIComponent(directory.id)}`,
        { enabled: !directory.enabled },
        'PATCH',
      )
      setDirectoryList((current) =>
        current?.runner === directory.runner_id
          ? { ...current, items: current.items?.map((entry) => (entry.id === updated.id ? updated : entry)) }
          : current,
      )
    } catch (err) {
      const message = err instanceof Error ? memoryErrorMessage(err) : '暂时无法保存，请重试。'
      setDirectoryError({ runner: directory.runner_id, message })
    } finally {
      setSavingDirectory(undefined)
    }
  }

  const resetKnowledgeList = useCallback(() => {
    setMemory(undefined)
    setMemoryIndex(0)
    setSearchResult(undefined)
    setRecall(undefined)
    setQuery('')
    setError('')
    setNotice('')
  }, [])

  useEffect(() => {
    function restoreFilters(event: StorageEvent) {
      if (event.storageArea !== window.localStorage || (event.key !== knowledgeFiltersKey && event.key !== null)) return
      setKnowledgeFilters(readKnowledgeFilters())
      resetKnowledgeList()
    }
    window.addEventListener('storage', restoreFilters)
    return () => window.removeEventListener('storage', restoreFilters)
  }, [resetKnowledgeList])

  function changeKnowledgeFilters(update: Partial<KnowledgeFilters>) {
    const next = { ...knowledgeFilters, ...update }
    setKnowledgeFilters(next)
    try {
      localStorage.setItem(knowledgeFiltersKey, JSON.stringify(next))
    } catch {
      // Retain the current page's selection when browser storage is unavailable.
    }
    resetKnowledgeList()
  }

  function changeProject(id: string) {
    setProject(id)
    setSelectedSkill(undefined)
    setSkillIndex(0)
    setJobIndex(0)
    setSkillTargetsOpen(false)
    setSkillTargets(undefined)
  }

  function changePage(next: Page) {
    setPage(next)
    setError('')
    setNotice('')
  }

  function searchMemories(term: string, index: number) {
    if (!currentKnowledgeScope) return
    run(async () => {
      const load = (pageIndex: number) =>
        mutate<MemorySearchPage>('search', {
          query: term,
          scope: currentKnowledgeScope,
          limit: memoryPageSize,
          ...(pageIndex > 0 ? { offset: pageIndex * memoryPageSize } : {}),
        })
      let result = await load(index)
      if (result.total !== undefined && index >= memoryPageCount(result.total) && index > 0) {
        index = Math.max(0, memoryPageCount(result.total) - 1)
        result = await load(index)
      }
      setSearchResult({
        selection: knowledgeSelection,
        query: term,
        index,
        hits: result.hits ?? [],
        hasNext: result.has_more === true,
        total: result.total,
      })
      if (result.degraded?.length) setNotice(result.degraded.join(' · '))
    })
  }

  function returnToRecordList(id: string, kind: 'memory' | 'skill', onReturn: () => void) {
    onReturn()
    requestAnimationFrame(() => {
      const row = document.getElementById(`${recordListId}-${kind}-${id}`)
      const fallback = document.getElementById(`${recordListId}-${kind}`)
      const target = row ?? fallback
      target?.focus()
    })
  }

  async function selectMemory(id: string) {
    const [item, history] = await Promise.all([
      read<Memory>(`memories/${id}`),
      read<Collection<Revision>>(`memories/${id}/revisions`),
    ])
    setMemory(item)
    setRevision(history.items ?? [])
  }

  async function selectSkill(skill: Skill, version = skill.latest_version) {
    const prefix = `skills/${skill.id}/versions/`
    const current = await read<SkillVersion>(prefix + version)
    const baseline =
      skill.published_version && skill.published_version !== version
        ? await read<SkillVersion>(prefix + skill.published_version)
        : undefined
    setInstallation(undefined)
    setSelectedSkill({ skill, current, baseline })
  }

  if (!active) return null
  if (enabled === undefined)
    return (
      <p role="status" className="px-1 py-4 text-sm text-muted-foreground">
        正在读取记忆服务…
      </p>
    )
  if (!enabled)
    return (
      <div className="rounded-xl border border-border bg-card p-4 text-sm sm:p-5">
        <div className="mb-5 flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/8 text-foreground">
            <Brain aria-hidden="true" className="size-5" strokeWidth={1.75} />
          </span>
          <div className="grid gap-1">
            <h3 className="text-base font-semibold">连接记忆服务</h3>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {availability?.setup ? '连接后，可在设置中开启记忆。' : '当前 Hub 尚未提供记忆服务。'}
            </p>
          </div>
        </div>
        {availability?.setup ? (
          <Form
            action={(data) =>
              run(async () => {
                try {
                  await mutate('connect', { url: input(data, 'url'), token: input(data, 'token') })
                } catch (err) {
                  if (err instanceof ApiError && err.status === 401) throw new Error('请重新登录 Hub 后再试。')
                  throw new Error('连接失败，请确认 Hub 上的 AiveMemory 已启动，地址和管理令牌正确。')
                }
                setPage('settings')
                setNotice('记忆服务已连接。')
              }, true)
            }
          >
            <label className="grid max-w-md gap-1.5 font-medium" htmlFor={tokenInputId}>
              管理令牌
              <Input
                id={tokenInputId}
                name="token"
                type="password"
                autoComplete="new-password"
                maxLength={512}
                required
              />
            </label>
            <details className="group max-w-md">
              <summary className="flex min-h-9 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <ChevronRight aria-hidden="true" className="size-4 transition-transform group-open:rotate-90" />
                自定义服务地址
              </summary>
              <Input
                className="mb-2"
                name="url"
                type="url"
                aria-label="AiveMemory 服务地址"
                defaultValue="http://127.0.0.1:24810"
                required
              />
            </details>
            <Button type="submit" className="mt-1 justify-self-start" disabled={busy}>
              {busy ? '正在连接…' : '连接记忆服务'}
              <ArrowRight aria-hidden="true" />
            </Button>
          </Form>
        ) : null}
        {error && (
          <p role="alert" className="mt-3 text-destructive">
            {error}
          </p>
        )}
      </div>
    )

  const choosingKnowledgeProject = page === 'memories'
  const projectPicker = (
    <div className="grid min-w-0 gap-1.5 @min-[440px]/memory:max-w-80">
      <label htmlFor={projectInputId} className="text-xs font-medium text-muted-foreground">
        查看项目
      </label>
      <Select
        value={choosingKnowledgeProject ? knowledgeProject : project}
        onValueChange={choosingKnowledgeProject ? (id) => changeKnowledgeFilters({ project: id }) : changeProject}
        disabled={busy || projects.length === 0}
      >
        <SelectTrigger id={projectInputId} className="w-full min-w-0 bg-card">
          <SelectValue placeholder="暂无记忆项目" />
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          {choosingKnowledgeProject && <SelectItem value={allProjects}>全部项目</SelectItem>}
          {projects.map((item) => (
            <SelectItem key={item.id} value={item.id} className="max-w-[min(20rem,85vw)]">
              <span className="truncate">{item.name}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )

  return (
    <div className="@container/memory min-w-0 text-sm">
      <Tabs.Root value={page} onValueChange={(id) => changePage(id as Page)} className="grid min-w-0 gap-4">
        <div className="flex min-w-0 items-center justify-between gap-2 border-b border-border">
          <Tabs.List aria-label="记忆中心分类" className="flex min-w-0 gap-1 overflow-x-auto">
            {pages.map(({ id, label, icon: Icon }) => (
              <Tabs.Trigger
                key={id}
                value={id}
                disabled={busy}
                className="relative inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-t-md border-b-2 border-transparent px-2.5 pb-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-[state=active]:border-foreground data-[state=active]:text-foreground @min-[460px]/memory:px-3.5"
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
                {label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          <Button
            variant="ghost"
            size="icon-sm"
            title="刷新记忆中心"
            aria-label="刷新记忆中心"
            disabled={busy || Boolean(savingDirectory) || savingMaster}
            onClick={() => setRefresh((v) => v + 1)}
          >
            <RefreshCw aria-hidden="true" />
          </Button>
        </div>
        {error && (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/35 bg-destructive/8 px-3 py-2.5 text-destructive"
          >
            <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-lg border border-border bg-card px-3 py-2.5 text-muted-foreground">
            {notice}
          </p>
        )}
        <Tabs.Content value={page} className="grid min-w-0 gap-4 focus-visible:outline-2 focus-visible:outline-ring">
          {page === 'observations' && (
            <MemoryObservations
              key={runner}
              runner={runner}
              projects={projects}
              enabled={masterEnabled}
              enabling={savingMaster}
              enableError={masterSaveError}
              refresh={refresh}
              onEnable={() => void toggleMaster()}
            />
          )}
          {page === 'memories' && (
            <div className="grid min-w-0 gap-1.5 @min-[440px]/memory:max-w-80">
              <Select
                value={knowledgeScope}
                disabled={busy}
                onValueChange={(value) => changeKnowledgeFilters({ scope: value as KnowledgeScope })}
              >
                <SelectTrigger aria-label="经验范围" className="w-full bg-card">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="start">
                  <SelectItem value="project">项目经验</SelectItem>
                  <SelectItem value="user">个人与跨项目经验</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          {choosingKnowledgeProject && knowledgeScope === 'project' && projectPicker}
          {page === 'skills' &&
            (project ? (
              projectPicker
            ) : (
              <div className="rounded-xl border border-border bg-card">
                {projectList ? (
                  masterEnabled === false ? (
                    <div className="grid justify-items-center pb-5">
                      <MemoryEmpty
                        title="记忆已关闭"
                        description="开启总开关后，记忆项目会随 Agent 使用工作目录自动出现。"
                      />
                      <Button variant="outline" size="sm" onClick={() => changePage('settings')}>
                        前往记忆设置
                      </Button>
                    </div>
                  ) : (
                    <MemoryEmpty title="还没有记忆项目" description="Agent 使用工作目录后，记忆项目会自动出现。" />
                  )
                ) : (
                  <p role="status" className="p-4 text-muted-foreground">
                    正在读取记忆项目…
                  </p>
                )}
              </div>
            ))}
          {page === 'memories' && (
            <div className="grid min-w-0 gap-4">
              <Form
                action={() => {
                  if (busy || !currentKnowledgeScope) return
                  setMemory(undefined)
                  setRecall(undefined)
                  const term = query.trim()
                  if (term) searchMemories(term, 0)
                  else setSearchResult(undefined)
                }}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <div className="relative min-w-36 flex-1">
                    <Search
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      id={`${recordListId}-memory`}
                      aria-label="搜索记忆"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder={currentKnowledgeScope ? '搜索经验' : '选择项目后可搜索经验'}
                      disabled={!currentKnowledgeScope}
                      maxLength={500}
                      className="pl-9"
                    />
                  </div>
                  <Button type="submit" disabled={busy || !currentKnowledgeScope}>
                    搜索
                  </Button>
                  {!activeSearch && (
                    <Select
                      disabled={busy}
                      value={state}
                      onValueChange={(status) => changeKnowledgeFilters({ status })}
                    >
                      <SelectTrigger aria-label="记忆状态" className="w-full @min-[520px]/memory:w-fit">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper" align="end">
                        <SelectItem value="all">全部状态</SelectItem>
                        {knowledgeStatuses.map((id) => (
                          <SelectItem key={id} value={id}>
                            {knowledgeState(id)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
                {(query.trim() || activeSearch) && (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setQuery('')
                        setRecall(undefined)
                        setSearchResult(undefined)
                        setMemory(undefined)
                      }}
                    >
                      清除搜索
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy || !query.trim()}
                      onClick={() =>
                        run(async () => {
                          setRecall(await mutate<Recall>('context', { query, scope: currentKnowledgeScope }))
                        })
                      }
                    >
                      <PanelTopOpen aria-hidden="true" />
                      预览任务上下文
                    </Button>
                  </div>
                )}
              </Form>
              {activeSearch && (
                <p role="status" className="text-xs break-words text-muted-foreground">
                  “{activeSearch.query}”的搜索结果 · 本页 {activeSearch.hits.length} 条
                </p>
              )}
              {recall && (
                <div className="grid gap-2 rounded-lg border border-border/70 bg-muted/25 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h4 className="font-semibold">任务上下文</h4>
                      <p className="text-xs text-muted-foreground">
                        {recall.estimated_tokens} / {recall.token_budget} tokens
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="关闭上下文预览"
                      onClick={() => setRecall(undefined)}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </div>
                  {recall.degraded?.length ? (
                    <p className="text-xs text-muted-foreground">{recall.degraded.join(' · ')}</p>
                  ) : null}
                  {[...recall.preferences, ...recall.knowledge, ...recall.lessons, ...recall.procedures].map((item) => (
                    <button
                      type="button"
                      className="rounded-md bg-background/60 p-2 text-left text-sm hover:bg-muted focus-visible:outline-ring"
                      key={item.id}
                      disabled={busy}
                      onClick={() => run(() => selectMemory(item.id))}
                    >
                      {item.summary || memoryTitle(item.title)}
                    </button>
                  ))}
                  {!recall.estimated_tokens && (
                    <p className="text-sm text-muted-foreground">没有找到相关的参考记忆。</p>
                  )}
                </div>
              )}
              {!memory && (
                <ul
                  aria-label="经验列表"
                  className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/70"
                >
                  {!activeSearch && (!memoryList || memoryList.error) ? (
                    <li>
                      <MemoryListStatus text={memoryList?.error ?? '正在读取经验…'} />
                    </li>
                  ) : (
                    !visibleRecords.length && (
                      <li>
                        <MemoryEmpty
                          title={
                            visibleIndex > 0
                              ? '这一页没有记忆'
                              : state !== 'all' || activeSearch
                                ? '没有匹配的经验'
                                : '还没有经验'
                          }
                          description={
                            visibleIndex > 0
                              ? '可以返回上一页继续查看。'
                              : state !== 'all' || activeSearch
                                ? '调整搜索词或状态筛选，再试一次。'
                                : '在会话中照常工作，系统会根据观察和验证结果自动学习。'
                          }
                        />
                      </li>
                    )
                  )}
                  {visibleRecords.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        id={`${recordListId}-memory-${item.id}`}
                        className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-3.5 text-left outline-none transition-colors hover:bg-muted/65 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[520px]/memory:px-4"
                        disabled={busy}
                        onClick={() => run(() => selectMemory(item.id))}
                      >
                        <span className="grid min-w-0 gap-1">
                          <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <BookOpen aria-hidden="true" className="size-3.5" />
                            {memoryTitle(item.title)}
                            {item.status && <MemoryStatus status={item.status} label={knowledgeState(item.status)} />}
                            <span>
                              {projects.find((entry) => entry.id === item.scope?.project_id)?.name ??
                                knowledgeScopeLabel(item, knowledgeScope)}
                            </span>
                            {confidenceLabel(item.confidence) && <span>{confidenceLabel(item.confidence)}</span>}
                          </span>
                          <span className="line-clamp-2 font-medium break-words">
                            {item.summary || memoryTitle(item.title)}
                          </span>
                        </span>
                        <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {!memory && (
                <MemoryPagination
                  label={activeSearch ? '搜索结果分页' : '经验分页'}
                  index={visibleIndex}
                  hasNext={hasMoreRecords}
                  total={activeSearch ? activeSearch.total : memoryList?.total}
                  disabled={busy || (!activeSearch && !memoryList)}
                  onChange={(index) =>
                    activeSearch ? searchMemories(activeSearch.query, index) : setMemoryIndex(index)
                  }
                />
              )}
              {memory && (
                <section
                  aria-label="记忆详情"
                  className="grid min-w-0 gap-4 rounded-lg border border-border/70 p-3 @min-[520px]/memory:p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="-ml-2"
                      onClick={() => returnToRecordList(memory.id, 'memory', () => setMemory(undefined))}
                    >
                      <ArrowRight aria-hidden="true" className="rotate-180" />
                      返回记忆列表
                    </Button>
                    <MemoryStatus status={memory.status} label={knowledgeState(memory.status)} />
                  </div>
                  <div className="grid gap-2">
                    <MemoryDetailTitle key={memory.id}>{memoryTitle(memory.title)}</MemoryDetailTitle>
                    <p className="leading-relaxed whitespace-pre-wrap break-words">{memory.content}</p>
                    <p className="text-xs text-muted-foreground">
                      {[
                        memoryTypeLabel(memory.type),
                        knowledgeScopeLabel(memory, knowledgeScope),
                        confidenceLabel(memory.confidence),
                        memory.evidence?.length ? `${memory.evidence.length} 条来源` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  {memory.status === 'candidate' && (
                    <MemoryDisclosure title="手动确认经验">
                      <MemoryReview
                        key={`${memory.id}:${memory.version}`}
                        busy={busy}
                        onDecision={(decision, reason) =>
                          run(async () => {
                            await mutate(`memories/${memory.id}/review`, { version: memory.version, decision, reason })
                            await selectMemory(memory.id)
                            setSearchResult(undefined)
                            setNotice(decision === 'approve' ? '经验已生效。' : '经验已拒绝。')
                          }, true)
                        }
                      />
                    </MemoryDisclosure>
                  )}
                  {memory.status === 'active' && (
                    <MemoryDisclosure key={`${memory.id}:${memory.version}`} title="更正经验">
                      <Form
                        action={(data) =>
                          run(async () => {
                            const content = input(data, 'content')
                            await mutate(
                              `memories/${memory.id}`,
                              {
                                version: memory.version,
                                title: input(data, 'title'),
                                summary: content.length > 240 ? `${content.slice(0, 239)}…` : content,
                                content,
                                reason: '用户更正经验',
                                evidence: [{ kind: 'user_confirmation', reference: '记忆中心手动更正' }],
                              },
                              'PATCH',
                            )
                            await selectMemory(memory.id)
                            setSearchResult(undefined)
                            setNotice('已更正经验。')
                          }, true)
                        }
                      >
                        <Input
                          required
                          name="title"
                          aria-label="经验标题"
                          defaultValue={memory.title}
                          maxLength={120}
                        />
                        <textarea
                          className={multiline}
                          required
                          name="content"
                          aria-label="更正后的经验"
                          defaultValue={memory.content}
                          maxLength={4000}
                        />
                        <Button className="justify-self-start" type="submit" size="sm" disabled={busy}>
                          保存更正
                        </Button>
                      </Form>
                    </MemoryDisclosure>
                  )}
                  {['active', 'stale', 'superseded'].includes(memory.status) && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="justify-self-start"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await mutate(
                            `memories/${memory.id}`,
                            { version: memory.version, status: 'archived', reason: '用户停止使用这条经验' },
                            'PATCH',
                          )
                          await selectMemory(memory.id)
                          setSearchResult(undefined)
                        }, true)
                      }
                    >
                      停止使用
                    </Button>
                  )}
                  {memory.status === 'archived' && (
                    <Button
                      size="sm"
                      variant="destructive"
                      className="justify-self-start"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm('永久删除此条记忆与版本历史？')) return
                        run(async () => {
                          await requestHub(operation(`memories/${memory.id}?version=${memory.version}`), {
                            method: 'DELETE',
                          })
                          setMemory(undefined)
                          setSearchResult(undefined)
                        }, true)
                      }}
                    >
                      永久删除
                    </Button>
                  )}
                  <MemoryDisclosure title="来源与版本历史">
                    <p className="text-xs break-all text-muted-foreground">记忆 ID {memory.id}</p>
                    {Object.entries(memory.applicability ?? {}).map(([key, value]) => (
                      <p className="text-sm break-words" key={key}>
                        {key} · {value}
                      </p>
                    ))}
                    {memory.evidence?.map((entry) => {
                      const href = memoryReferenceHref(entry.reference)
                      return (
                        <p key={entry.id} className="text-xs break-words">
                          {entry.summary || memoryTitle(entry.kind)}{' '}
                          {href ? (
                            <a href={href} className="text-primary underline underline-offset-2">
                              查看来源会话
                            </a>
                          ) : (
                            <span className="text-muted-foreground">{entry.reference}</span>
                          )}
                        </p>
                      )
                    })}
                    {memory.relations?.map((entry) => (
                      <p key={entry.kind + entry.target_id} className="text-xs break-words">
                        {entry.kind} · {entry.target_id}
                      </p>
                    ))}
                    {revision.map((entry) => (
                      <MemoryDisclosure
                        key={entry.version}
                        title={`v${entry.version} · ${entry.reason || entry.created_at}`}
                      >
                        <p className="text-xs text-muted-foreground">{entry.created_at}</p>
                        <p className={plain}>{entry.snapshot?.content}</p>
                      </MemoryDisclosure>
                    ))}
                  </MemoryDisclosure>
                  {memory.status === 'active' && (
                    <MemoryDisclosure title="共享到其他范围">
                      <Form
                        action={(data) => {
                          if (!window.confirm('确认将此条记忆复制到所选范围？')) return
                          run(async () => {
                            const destination = input(data, 'destination')
                            await mutate(`memories/${memory.id}/review`, {
                              version: memory.version,
                              decision: 'promote',
                              reason: input(data, 'reason'),
                              target_scope: destination === 'user' ? { kind: 'user' } : scope(destination),
                            })
                            setNotice('已按审核决定共享。')
                          }, true)
                        }}
                      >
                        <Select
                          name="destination"
                          defaultValue={memory.scope?.kind === 'user' ? projects[0]?.id : 'user'}
                          required
                        >
                          <SelectTrigger aria-label="共享目标范围" className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent position="popper">
                            {memory.scope?.kind !== 'user' && <SelectItem value="user">个人与跨项目范围</SelectItem>}
                            {projects
                              .filter((entry) => entry.id !== memory.scope?.project_id)
                              .map((entry) => (
                                <SelectItem key={entry.id} value={entry.id}>
                                  {entry.name}
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                        <Input
                          name="reason"
                          required
                          aria-label="共享理由"
                          placeholder="填写共享理由"
                          maxLength={500}
                        />
                        <Button
                          className="justify-self-start"
                          type="submit"
                          size="sm"
                          disabled={busy || (memory.scope?.kind === 'user' && !projects.length)}
                        >
                          共享
                        </Button>
                      </Form>
                    </MemoryDisclosure>
                  )}
                  <MemoryDisclosure title="记录独立验证">
                    <Form
                      action={(data) =>
                        run(async () => {
                          await mutate('feedback', {
                            memory_id: memory.id,
                            version: memory.version,
                            outcome: input(data, 'outcome'),
                            evidence: { kind: 'user_confirmation', reference: input(data, 'reference') },
                            applicability: memory.applicability,
                          })
                          await selectMemory(memory.id)
                        }, true)
                      }
                    >
                      <Select name="outcome" defaultValue="success">
                        <SelectTrigger aria-label="验证结果" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper">
                          <SelectItem value="success">成功</SelectItem>
                          <SelectItem value="failure">失败</SelectItem>
                          <SelectItem value="inapplicable">不适用</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        required
                        name="reference"
                        aria-label="独立证据引用"
                        placeholder="验证报告或任务编号"
                        maxLength={500}
                      />
                      <Button className="justify-self-start" type="submit" size="sm" variant="outline" disabled={busy}>
                        保存验证结果
                      </Button>
                    </Form>
                  </MemoryDisclosure>
                </section>
              )}
              {!memory && (currentKnowledgeScope || projects.length > 0) && (
                <MemoryDisclosure title="添加记忆" icon={<Plus aria-hidden="true" className="size-4" />}>
                  <Form
                    action={(data) => {
                      const target = input(data, 'project')
                      if (!currentKnowledgeScope && !projects.some((item) => item.id === target)) return
                      run(async () => {
                        await mutate('memories', {
                          scope: currentKnowledgeScope ?? scope(target),
                          type: input(data, 'type'),
                          title: input(data, 'title'),
                          content: input(data, 'content'),
                          activate: true,
                          evidence: [{ kind: 'user_confirmation', reference: '记忆中心手动添加' }],
                        })
                        setNotice('已保存经验。')
                      }, true)
                    }}
                  >
                    {!currentKnowledgeScope && (
                      <Select name="project" required>
                        <SelectTrigger aria-label="保存到项目" className="w-full">
                          <SelectValue placeholder="选择保存项目" />
                        </SelectTrigger>
                        <SelectContent position="popper">
                          {projects.map((item) => (
                            <SelectItem key={item.id} value={item.id}>
                              {item.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    <Select name="type" defaultValue="semantic">
                      <SelectTrigger aria-label="记忆类型" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        {['semantic', 'episodic', 'preference', 'decision', 'lesson', 'procedural'].map((id) => (
                          <SelectItem key={id} value={id}>
                            {memoryTypeLabel(id)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input required name="title" aria-label="记忆标题" placeholder="标题" maxLength={120} />
                    <textarea
                      className={multiline}
                      required
                      name="content"
                      aria-label="记忆正文"
                      placeholder="记录想让 Agent 以后参考的内容"
                      maxLength={4000}
                    />
                    <Button className="justify-self-start" type="submit" size="sm" disabled={busy}>
                      保存经验
                    </Button>
                  </Form>
                </MemoryDisclosure>
              )}
            </div>
          )}
          {page === 'skills' && project && (
            <div className="grid min-w-0 gap-4">
              {!selectedSkill && (
                <ul
                  id={`${recordListId}-skill`}
                  tabIndex={-1}
                  aria-label="项目技能列表"
                  className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/70"
                >
                  {!skillList || skillList.error ? (
                    <li>
                      <MemoryListStatus text={skillList?.error ?? '正在读取技能…'} />
                    </li>
                  ) : (
                    !skills.length && (
                      <li>
                        <MemoryEmpty
                          title={skillIndex > 0 ? '这一页没有技能' : '还没有项目技能'}
                          description={
                            skillIndex > 0
                              ? '可以返回上一页继续查看。'
                              : '将已验证的记忆整理成技能，供 Agent 在类似任务中复用。'
                          }
                        />
                      </li>
                    )
                  )}
                  {skills.map((skill) => (
                    <li key={skill.id} className="p-3 @min-[520px]/memory:p-4">
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          id={`${recordListId}-skill-${skill.id}`}
                          className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md py-1 text-left font-medium outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
                          disabled={busy}
                          onClick={() => run(() => selectSkill(skill))}
                        >
                          <span className="min-w-0 break-words">{skill.name}</span>
                          <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                            v{skill.latest_version}
                            <ChevronRight aria-hidden="true" className="size-4" />
                          </span>
                        </button>
                        {skill.published_version > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => run(() => selectSkill(skill, skill.published_version))}
                          >
                            已发布 v{skill.published_version}
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {!selectedSkill && (
                <MemoryPagination
                  label="项目技能分页"
                  index={skillIndex}
                  hasNext={skillList?.hasNext ?? false}
                  total={skillList?.total}
                  disabled={busy || !skillList}
                  onChange={setSkillIndex}
                />
              )}
              {selectedSkill &&
                (() => {
                  const { skill, current, baseline } = selectedSkill
                  const prefix = `skills/${skill.id}`
                  const versionPath = `${prefix}/versions/${current.version}`
                  const targets = (directories?.items ?? []).flatMap((directory) =>
                    directory.providers
                      .filter((entry) => entry.project_id === project)
                      .map((entry) => ({
                        key: JSON.stringify([directory.id, entry.provider_id]),
                        provider_id: entry.provider_id,
                        cwd: directory.cwd,
                      })),
                  )
                  return (
                    <section
                      aria-label="技能详情"
                      className="grid min-w-0 gap-4 rounded-lg border border-border/70 p-3 @min-[520px]/memory:p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="-ml-2"
                          onClick={() => returnToRecordList(skill.id, 'skill', () => setSelectedSkill(undefined))}
                        >
                          <ArrowRight aria-hidden="true" className="rotate-180" />
                          返回技能列表
                        </Button>
                        <MemoryStatus status={current.status} label={states[current.status] ?? current.status} />
                      </div>
                      <MemoryDetailTitle key={`${skill.id}:${current.version}`}>
                        {skill.name} · v{current.version}
                      </MemoryDetailTitle>
                      {[...new Set([...Object.keys(current.files), ...Object.keys(baseline?.files ?? {})])]
                        .sort()
                        .map((file) => {
                          const difference =
                            baseline && (baseline.files[file] === current.files[file] ? ' · 无变化' : ' · 已变更')
                          return (
                            <MemoryDisclosure key={file} open={file === 'SKILL.md'} title={file + (difference || '')}>
                              {baseline && baseline.files[file] !== current.files[file] && (
                                <pre className={plain}>
                                  已发布版本{'\n'}
                                  {baseline.files[file] ?? '—'}
                                </pre>
                              )}
                              <pre className={plain}>{current.files[file] ?? '已移除'}</pre>
                            </MemoryDisclosure>
                          )
                        })}
                      {current.status === 'candidate' && (
                        <>
                          <MemoryReview
                            key={current.digest}
                            busy={busy}
                            onDecision={(decision, reason) =>
                              run(async () => {
                                await mutate(`${versionPath}/review`, { decision, reason, digest: current.digest })
                                await selectSkill(skill, current.version)
                              }, true)
                            }
                          />
                          <MemoryDisclosure title="录入测试结果">
                            <Form
                              action={(data) =>
                                run(async () => {
                                  await mutate(`${versionPath}/evaluation`, {
                                    digest: current.digest,
                                    environment: input(data, 'environment'),
                                    reference: input(data, 'reference'),
                                    passed: input(data, 'result') === 'passed',
                                  })
                                  await selectSkill(skill, current.version)
                                })
                              }
                            >
                              <Input name="environment" required aria-label="测试环境" placeholder="测试环境" />
                              <Input name="reference" required aria-label="测试报告引用" placeholder="测试报告引用" />
                              <Select name="result" defaultValue="passed">
                                <SelectTrigger aria-label="测试结果" className="w-full">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent position="popper">
                                  <SelectItem value="passed">通过</SelectItem>
                                  <SelectItem value="failed">失败</SelectItem>
                                </SelectContent>
                              </Select>
                              <Button className="justify-self-start" type="submit" size="sm" disabled={busy}>
                                记录测试结果
                              </Button>
                            </Form>
                          </MemoryDisclosure>
                        </>
                      )}
                      {(current.status === 'approved' ||
                        (current.status === 'published' && skill.published_version !== current.version)) && (
                        <Button
                          size="sm"
                          className="justify-self-start"
                          disabled={busy}
                          onClick={() => {
                            const action = current.status === 'approved' ? 'publish' : 'rollback'
                            if (!window.confirm('确认将此版本设为当前发布版本？')) return
                            run(async () => {
                              await mutate(`${prefix}/${action}`, { version: current.version, digest: current.digest })
                              await selectSkill({ ...skill, published_version: current.version }, current.version)
                            }, true)
                          }}
                        >
                          {current.status === 'approved' ? '发布此版本' : '回滚到此版本'}
                        </Button>
                      )}
                      <MemoryDisclosure title="版本与来源">
                        <p className="text-xs break-all text-muted-foreground">SHA-256 {current.digest}</p>
                        <Form action={(data) => run(() => selectSkill(skill, Number(input(data, 'version'))))}>
                          <div className="flex flex-wrap items-end gap-2">
                            <label
                              htmlFor={`${recordListId}-skill-version`}
                              className="grid min-w-24 flex-1 gap-1.5 text-sm font-medium"
                            >
                              版本号
                              <Input
                                key={current.version}
                                id={`${recordListId}-skill-version`}
                                name="version"
                                type="number"
                                min="1"
                                max={skill.latest_version}
                                aria-label="历史技能版本"
                                defaultValue={current.version}
                                required
                              />
                            </label>
                            <Button variant="outline" type="submit" disabled={busy}>
                              查看版本
                            </Button>
                          </div>
                        </Form>
                        {current.sources?.map((item) => (
                          <p key={item.memory_id} className="text-xs break-words">
                            来源 {item.memory_id} · v{item.version}
                          </p>
                        ))}
                        {current.evaluations?.map((evaluation) => (
                          <p key={evaluation.id} className="text-xs break-words">
                            {evaluation.passed ? '测试通过' : '测试失败'} · {evaluation.environment} ·{' '}
                            {evaluation.reference}
                          </p>
                        ))}
                      </MemoryDisclosure>
                      {current.version === skill.published_version && targets.length > 0 && (
                        <MemoryDisclosure title="安装到工作目录">
                          <Form
                            action={(data) => {
                              const target = targets.find((entry) => entry.key === input(data, 'target'))
                              const action = input(data, 'action')
                              if (!target || (action !== 'status' && !window.confirm('确认对所选工作目录执行此操作？')))
                                return
                              run(async () => {
                                const result = await mutate<{ installed: boolean; version?: number }>('skill-install', {
                                  id: skill.id,
                                  version: current.version,
                                  digest: current.digest,
                                  runner,
                                  provider: target.provider_id,
                                  cwd: target.cwd,
                                  action,
                                  confirm: true,
                                })
                                setInstallation(result)
                              })
                            }}
                          >
                            <Select
                              name="target"
                              defaultValue={targets[0].key}
                              onValueChange={() => setInstallation(undefined)}
                            >
                              <SelectTrigger aria-label="技能安装目录" className="w-full">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent position="popper" className="max-w-[calc(100vw-24px)]">
                                {targets.map((target) => (
                                  <SelectItem key={target.key} value={target.key}>
                                    <span className="min-w-0 truncate">
                                      {formatProviderName(target.provider_id)} · {target.cwd}
                                    </span>
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Select name="action" defaultValue="status">
                              <SelectTrigger aria-label="技能安装操作" className="w-full">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent position="popper">
                                <SelectItem value="status">检查安装状态</SelectItem>
                                <SelectItem value="install">安装当前发布版本</SelectItem>
                                <SelectItem value="remove">卸载</SelectItem>
                              </SelectContent>
                            </Select>
                            <Button
                              className="justify-self-start"
                              type="submit"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                            >
                              应用操作
                            </Button>
                            {installation && (
                              <p className="text-sm text-muted-foreground">
                                {installation.installed ? `已安装 v${installation.version}` : '此目录未安装此技能'}
                              </p>
                            )}
                          </Form>
                        </MemoryDisclosure>
                      )}
                    </section>
                  )
                })()}
              {!selectedSkill && (
                <MemoryDisclosure title="提议技能" icon={<Plus aria-hidden="true" className="size-4" />}>
                  <Form
                    action={(data) =>
                      run(async () => {
                        const existing = input(data, 'existing')
                        await mutate('skills/candidates', {
                          scope: scope(project),
                          name: input(data, 'name'),
                          description: input(data, 'description'),
                          memory_ids: input(data, 'memories')
                            .split(/[\s,]+/)
                            .filter(Boolean),
                          ...(existing !== 'new' ? { existing_id: existing } : {}),
                        })
                        setNotice('已提交技能提案。')
                      }, true)
                    }
                  >
                    <Input
                      name="name"
                      required
                      aria-label="技能名称"
                      placeholder="技能名称，例如 project-tests"
                      maxLength={64}
                    />
                    <Input
                      name="description"
                      required
                      aria-label="技能用途"
                      placeholder="适合哪些任务"
                      maxLength={500}
                    />
                    <Input name="memories" required aria-label="来源记忆 ID" placeholder="来源记忆 ID，以逗号分隔" />
                    <Select
                      name="existing"
                      defaultValue="new"
                      onOpenChange={(open) => {
                        if (open) setSkillTargetsOpen(true)
                      }}
                    >
                      <SelectTrigger aria-label="新技能或修订已有技能" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        <SelectItem value="new">新技能</SelectItem>
                        {!skillTargets && (
                          <SelectItem value="loading" disabled>
                            正在读取已有技能…
                          </SelectItem>
                        )}
                        {(skillTargets?.project === project ? skillTargets.items : []).map((skill) => (
                          <SelectItem value={skill.id} key={skill.id}>
                            修订 {skill.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button className="justify-self-start" type="submit" size="sm" disabled={busy}>
                      提交提案
                    </Button>
                  </Form>
                </MemoryDisclosure>
              )}
            </div>
          )}
          {page === 'settings' && (
            <div className="@container grid min-w-0 gap-4">
              <MemoryMasterSwitch
                enabled={masterEnabled}
                saving={savingMaster}
                error={masterSaveError || masterLoadError}
                onToggle={() => void toggleMaster()}
              />
              <MemoryDirectoryList
                runnerName={runnerName || (runner === 'local' ? '本机' : runner)}
                directories={directories?.items}
                masterEnabled={masterEnabled}
                loadError={directories?.error}
                saveError={directoryError?.runner === runner ? directoryError.message : undefined}
                savingId={savingDirectory}
                onToggle={(directory) => void toggleDirectory(directory)}
              />
              {project && (
                <MemoryDisclosure title="项目工具">
                  {projectPicker}
                  <MemoryDisclosure
                    title="从历史会话提取记忆"
                    description={
                      masterEnabled === false
                        ? '开启记忆总开关后可提取。'
                        : '从当前执行机对应目录中的指定会话提取记忆。'
                    }
                  >
                    <Form
                      action={(data) => {
                        if (masterEnabled === false) return
                        run(async () => {
                          const result = await mutate<MemoryImportResult>('import', {
                            runner,
                            project,
                            session: input(data, 'session'),
                            provider: input(data, 'provider'),
                            pages: Number(input(data, 'pages')),
                            confirm: true,
                          })
                          setNotice(
                            '已读取 ' +
                              result.pages +
                              ' 页，' +
                              result.queued +
                              ' 条已加入队列。' +
                              (result.truncated ? '会话还有更早内容。' : ''),
                          )
                        }, true)
                      }}
                    >
                      <div className="grid gap-3 @lg:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_minmax(0,5rem)]">
                        <MemoryProviderField disabled={busy} />
                        <label
                          htmlFor={`${projectInputId}-session`}
                          className="grid min-w-0 gap-1.5 text-xs font-medium"
                        >
                          会话 ID
                          <Input
                            id={`${projectInputId}-session`}
                            name="session"
                            required
                            placeholder="输入会话 ID"
                            maxLength={160}
                          />
                        </label>
                        <label htmlFor={`${projectInputId}-pages`} className="grid min-w-0 gap-1.5 text-xs font-medium">
                          读取页数
                          <Input
                            id={`${projectInputId}-pages`}
                            name="pages"
                            type="number"
                            min="1"
                            max="5"
                            defaultValue="1"
                            required
                          />
                        </label>
                      </div>
                      <Button
                        type="submit"
                        variant="outline"
                        className="mt-1 justify-self-start"
                        disabled={busy || masterEnabled === false}
                      >
                        读取会话并提取
                      </Button>
                    </Form>
                  </MemoryDisclosure>
                  <MemoryDisclosure title="后台任务" description="生成候选经验、整合相似记忆或检查记忆时效。">
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          ['reflect', '生成候选经验'],
                          ['consolidate', '整合记忆'],
                          ['mark_stale', '检查时效'],
                        ] as const
                      ).map(([type, label]) => (
                        <Button
                          size="sm"
                          variant="outline"
                          key={type}
                          disabled={busy}
                          onClick={() =>
                            run(async () => {
                              await mutate('jobs', { type, scope: scope(project) })
                              setNotice('已加入后台队列。')
                            }, true)
                          }
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                    {!jobList || jobList.error ? (
                      <MemoryListStatus text={jobList?.error ?? '正在读取后台任务…'} />
                    ) : jobs.length ? (
                      <ul className="divide-y divide-border rounded-lg border border-border bg-background/40">
                        {jobs.map((job) => (
                          <li
                            key={job.id}
                            className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2"
                          >
                            <div className="grid min-w-0 gap-1">
                              <span className="break-words font-medium">
                                {(
                                  {
                                    reflect: '生成候选经验',
                                    consolidate: '整合记忆',
                                    mark_stale: '检查时效',
                                  } as Record<string, string>
                                )[job.type] ?? job.type}
                              </span>
                              <span className="break-words text-xs text-muted-foreground">
                                {states[job.status] ?? job.status} · 尝试 {job.attempt} 次
                              </span>
                              {job.error && <p className="break-all text-xs text-muted-foreground">{job.error}</p>}
                            </div>
                            {['queued', 'running', 'retry'].includes(job.status) && (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy}
                                onClick={() =>
                                  run(async () => {
                                    await mutate(`jobs/${job.id}/cancel`, {})
                                  }, true)
                                }
                              >
                                取消
                              </Button>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        {jobIndex > 0 ? '这一页没有后台任务。' : '暂无后台任务。'}
                      </p>
                    )}
                    <MemoryPagination
                      label="后台任务分页"
                      index={jobIndex}
                      hasNext={jobList?.hasNext ?? false}
                      total={jobList?.total}
                      disabled={busy || !jobList}
                      onChange={setJobIndex}
                    />
                  </MemoryDisclosure>
                </MemoryDisclosure>
              )}
              <MemoryDisclosure title="服务诊断">
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs @lg:grid-cols-4">
                  <div className="grid gap-1">
                    <dt className="text-muted-foreground">记忆服务</dt>
                    <dd>{status?.status === 'ready' ? '运行正常' : '暂不可用'}</dd>
                  </div>
                  <div className="grid gap-1">
                    <dt className="text-muted-foreground">执行机采集</dt>
                    <dd>
                      {masterEnabled === false
                        ? '已暂停'
                        : outbox
                          ? outbox.enabled
                            ? '已开启'
                            : '未开启'
                          : '暂不可用'}
                    </dd>
                  </div>
                  <div className="grid gap-1">
                    <dt className="text-muted-foreground">待提交</dt>
                    <dd>{outbox?.outbox ? `${outbox.outbox.queued} 条` : '—'}</dd>
                  </div>
                  <div className="grid gap-1">
                    <dt className="text-muted-foreground">已丢弃</dt>
                    <dd>{outbox?.outbox?.dropped ?? '—'}</dd>
                  </div>
                  <div className="grid gap-1">
                    <dt className="text-muted-foreground">最近采集</dt>
                    <dd>{formatDateTime(outbox?.outbox?.lastCapturedAt) || '—'}</dd>
                  </div>
                  <div className="grid gap-1">
                    <dt className="text-muted-foreground">最近提交</dt>
                    <dd>{formatDateTime(outbox?.outbox?.lastDeliveredAt) || '—'}</dd>
                  </div>
                  <div className="grid gap-1">
                    <dt className="text-muted-foreground">自动提炼</dt>
                    <dd>
                      {status?.automatic_learning === false
                        ? '已暂停'
                        : status?.llm === 'disabled'
                          ? '规则学习中 · 未配置提炼模型'
                          : status?.learning
                            ? `${status.learning.pending} 条待处理 · ${status.learning.retrying} 条重试中`
                            : '—'}
                    </dd>
                  </div>
                  <div className="grid gap-1">
                    <dt className="text-muted-foreground">最近提炼</dt>
                    <dd>
                      {formatDateTime(
                        status?.learning?.last_completed_at ? Date.parse(status.learning.last_completed_at) : undefined,
                      ) || '—'}
                    </dd>
                  </div>
                  <div className="grid gap-1">
                    <dt className="text-muted-foreground">最近提供经验</dt>
                    <dd>{formatDateTime(outbox?.outbox?.lastRecallAt) || '—'}</dd>
                  </div>
                </dl>
                {outbox?.outbox?.unavailable && (
                  <p className="text-xs text-destructive">当前执行机无法写入记忆队列，正在重试。</p>
                )}
                {status && (
                  <details className="grid text-xs text-muted-foreground">
                    <summary className="min-h-8 cursor-pointer leading-8">查看模型、索引和调度详情</summary>
                    <pre className={plain}>{JSON.stringify(status, null, 2)}</pre>
                    <p className="mt-2 leading-5">
                      模型设置可在 Hub 上的 AiveMemory TOML 配置文件中修改，重启记忆服务后生效。
                    </p>
                  </details>
                )}
              </MemoryDisclosure>
            </div>
          )}
        </Tabs.Content>
      </Tabs.Root>
    </div>
  )
}
