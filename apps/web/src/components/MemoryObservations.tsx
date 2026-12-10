import { useEffect, useState } from 'react'
import { ArrowUpRight, Search, Trash2 } from 'lucide-react'
import { ApiError, requestHub } from '../lib/api'
import { formatDateTime } from '../lib/format'
import type { MemoryProject } from '@aiveos/protocol'
import {
  MemoryEmpty,
  MemoryPagination,
  memoryPageCount,
  memoryPageSize,
  memorySessionHref,
  memoryTitle,
} from './MemoryRecordUI'
import { formatProviderName } from './MemorySettingsFields'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

type Observation = {
  id: string
  project_id: string
  runner_id: string
  provider_id: string
  session_id: string
  turn_id: string
  kind: string
  title: string
  summary: string
  created_at: string
  occurred_at?: string
}

type ObservationPage = { items: Observation[] | null; has_more?: boolean; total?: number }

const observationKinds: Record<string, string> = {
  user_prompt: '用户消息',
  tool_activity: '工具操作',
  assistant_reply: 'Agent 回复',
  correction: '用户纠正',
  decision: '项目决定',
  test_result: '测试结果',
  turn_status: '回合状态',
  lesson_recall: '已提供经验',
  failure: '任务失败',
  compaction: '会话压缩',
}

const allProjects = ':all:'
const turnStatusText: Record<string, string> = {
  'Turn completed.': '回合已完成',
  'Turn interrupted.': '回合已中断',
  'Turn failed.': '回合已失败',
  'Lesson context provided.': '已向本回合提供相关经验。',
}

function errorLabel(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return '请重新登录后再试。'
    if (error.status === 404 || error.status === 426)
      return '当前记忆服务无法读取会话记录，请检查 Hub 和 AiveMemory 版本。'
  }
  return '暂时无法访问会话记录，请重试。'
}

function groupByTurn(items: Observation[]) {
  const groups = new Map<string, Observation[]>()
  for (const item of items) {
    const key = JSON.stringify([item.project_id, item.runner_id, item.provider_id, item.session_id, item.turn_id])
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return [...groups.entries()]
}

export default function MemoryObservations({
  runner,
  projects,
  enabled,
  enabling,
  enableError,
  refresh,
  onEnable,
}: {
  runner: string
  projects: MemoryProject[]
  enabled?: boolean
  enabling: boolean
  enableError?: string
  refresh: number
  onEnable: () => void
}) {
  const [project, setProject] = useState(allProjects)
  const [kind, setKind] = useState('all')
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [result, setResult] = useState<{ route: string; page?: ObservationPage; error?: string }>()
  const [pendingDelete, setPendingDelete] = useState<string>()
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>()
  const [reload, setReload] = useState(0)
  const currentProject = projects.some((item) => item.id === project) ? project : allProjects
  const route = `/api/memory/observations?${new URLSearchParams({
    runner_id: runner,
    limit: String(memoryPageSize),
    offset: String(index * memoryPageSize),
    ...(currentProject !== allProjects ? { project_id: currentProject } : {}),
    ...(kind !== 'all' ? { kind } : {}),
    ...(query ? { query } : {}),
  })}`
  const current = result?.route === route ? result : undefined
  const items = current?.page?.items ?? []
  const groups = groupByTurn(items)

  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh and reload reread the current page.
  useEffect(() => {
    const abort = new AbortController()
    let busy = false
    const load = async () => {
      if (busy) return
      busy = true
      try {
        const page = await requestHub<ObservationPage>(route, { signal: abort.signal })
        if (abort.signal.aborted) return
        if (page.total !== undefined && index >= memoryPageCount(page.total) && index > 0) {
          setIndex(Math.max(0, memoryPageCount(page.total) - 1))
          return
        }
        setResult({ route, page })
      } catch (error) {
        if (!abort.signal.aborted) setResult({ route, error: errorLabel(error) })
      } finally {
        busy = false
      }
    }
    void load()
    const timer =
      index === 0
        ? window.setInterval(() => {
            if (!document.hidden) void load()
          }, 5000)
        : undefined
    return () => {
      abort.abort()
      if (timer !== undefined) window.clearInterval(timer)
    }
  }, [index, refresh, reload, route])

  async function forget(item: Observation) {
    if (!window.confirm('删除这条会话记录？')) return
    setPendingDelete(item.id)
    setFeedback(undefined)
    try {
      await requestHub(`/api/memory/observations/${encodeURIComponent(item.id)}`, { method: 'DELETE' })
      setFeedback({ message: '已删除会话记录。' })
      if (items.length === 1 && index > 0) setIndex((value) => value - 1)
      else setReload((value) => value + 1)
    } catch (error) {
      setFeedback({ message: errorLabel(error), error: true })
    } finally {
      setPendingDelete(undefined)
    }
  }

  return (
    <section aria-label="会话记录" className="grid min-w-0 gap-3">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          setIndex(0)
          setQuery(draft.trim())
        }}
      >
        <div className="relative min-w-36 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={200}
            className="pl-9"
            aria-label="搜索会话记录"
            placeholder="搜索会话记录"
          />
        </div>
        <Button type="submit">搜索</Button>
        {query && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setIndex(0)
              setDraft('')
              setQuery('')
            }}
          >
            清除
          </Button>
        )}
      </form>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Select
          value={currentProject}
          onValueChange={(value) => {
            setProject(value)
            setIndex(0)
          }}
        >
          <SelectTrigger aria-label="会话记录项目" className="min-w-0 max-w-full bg-card">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value={allProjects}>全部项目</SelectItem>
            {projects.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={kind}
          onValueChange={(value) => {
            setKind(value)
            setIndex(0)
          }}
        >
          <SelectTrigger aria-label="会话记录类型" className="bg-card">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value="all">全部类型</SelectItem>
            {Object.entries(observationKinds).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {feedback && (
        <p
          role={feedback.error ? 'alert' : 'status'}
          className={feedback.error ? 'text-destructive' : 'text-muted-foreground'}
        >
          {feedback.message}
        </p>
      )}
      {enableError && (
        <p role="alert" className="text-destructive">
          {enableError}
        </p>
      )}
      {!current ? (
        <p role="status" className="py-4 text-sm text-muted-foreground">
          正在读取会话记录…
        </p>
      ) : current.error ? (
        <p role="alert" className="rounded-lg border border-destructive/35 p-3 text-destructive">
          {current.error}
        </p>
      ) : groups.length === 0 ? (
        <div className="grid justify-items-center rounded-xl border border-border bg-card">
          <MemoryEmpty
            title={query || kind !== 'all' || index ? '没有匹配的会话记录' : '还没有会话记录'}
            description={
              enabled === false
                ? '开启记忆后，Agent 的会话会自动记录在这里。'
                : query || kind !== 'all'
                  ? '调整搜索词或筛选条件后再试。'
                  : '在这台执行机上启动会话后，消息和工具操作会出现在这里。'
            }
          />
          {enabled === false && (
            <Button type="button" size="sm" className="mb-5" disabled={enabling} onClick={onEnable}>
              {enabling ? '正在开启…' : '开启自动记忆'}
            </Button>
          )}
        </div>
      ) : (
        <div className="grid min-w-0 gap-3">
          {groups.map(([key, [latest, ...older]]) => {
            const records = [latest, ...older]
            const projectName = projects.find((entry) => entry.id === latest.project_id)?.name ?? '项目'
            return (
              <article key={key} className="min-w-0 overflow-hidden rounded-lg border border-border/70 bg-card">
                <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-border/70 bg-muted/25 px-3 py-1.5">
                  <span className="min-w-0 flex-1 wrap-anywhere font-medium">{projectName}</span>
                  <span className="text-xs text-muted-foreground">{formatProviderName(latest.provider_id)}</span>
                  <Button asChild variant="ghost" size="sm">
                    <a href={memorySessionHref(latest.runner_id, latest.session_id)}>
                      查看会话
                      <ArrowUpRight aria-hidden="true" />
                    </a>
                  </Button>
                </header>
                <ol className="divide-y divide-border/70">
                  {records.toReversed().map((item) => (
                    <li
                      key={item.id}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 px-3 py-2.5"
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-xs font-medium">
                          {observationKinds[item.kind] ?? memoryTitle(item.title)}
                        </span>
                        <time dateTime={item.occurred_at ?? item.created_at} className="text-xs text-muted-foreground">
                          {formatDateTime(Date.parse(item.occurred_at ?? item.created_at))}
                        </time>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="row-span-2 text-muted-foreground hover:text-destructive"
                        aria-label="删除这条会话记录"
                        title="删除这条会话记录"
                        disabled={Boolean(pendingDelete)}
                        onClick={() => void forget(item)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                      <p className="min-w-0 wrap-anywhere leading-relaxed whitespace-pre-wrap">
                        {item.kind === 'turn_status' || item.kind === 'lesson_recall'
                          ? (turnStatusText[item.summary] ?? item.summary)
                          : item.summary}
                      </p>
                    </li>
                  ))}
                </ol>
              </article>
            )
          })}
        </div>
      )}
      <MemoryPagination
        label="会话记录分页"
        index={index}
        hasNext={current?.page?.has_more === true}
        total={current?.page?.total}
        disabled={!current || Boolean(pendingDelete)}
        onChange={setIndex}
      />
    </section>
  )
}
