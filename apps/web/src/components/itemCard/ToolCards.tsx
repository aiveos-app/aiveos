import type { AgentItem, ItemStatus } from '@aiveos/protocol'
import { FileText, MessageSquarePlus } from 'lucide-react'
import CopyButton from '../CopyButton'
import PlanCard from '../PlanCard'
import { planUpdateSteps, taskRequest, taskResults, type ToolItem } from '../../lib/agyToolCards'
import { isReadTool, isSearchTool, readFileInput, stepStatus } from '../../lib/processSteps'
import { Collapsible, Pre, StatusDot, ToolDetails, ToolSection, type LinkContext } from './Collapsible'

/** A row of a `webSearch` result, in whichever of the usual shapes it arrived. */
function searchResultLine(result: unknown): { title: string; url?: string; snippet?: string } | null {
  if (!result || typeof result !== 'object') return null
  const record = result as Record<string, unknown>
  const pick = (keys: string[]) =>
    keys.map((key) => record[key]).find((v): v is string => typeof v === 'string' && v.length > 0)
  const title = pick(['title', 'name', 'headline'])
  const url = pick(['url', 'link', 'href'])
  const snippet = pick(['snippet', 'description', 'text', 'summary'])
  // Nothing recognizable means the raw JSON is not worth showing either: the
  // caller falls back to the neutral sentence, which is what this card said
  // before results were mapped at all.
  if (!title && !url) return null
  return { title: title ?? url ?? '', ...(url ? { url } : {}), ...(snippet ? { snippet } : {}) }
}

function readFileRange(params: Record<string, unknown>): string | undefined {
  const { StartLine: start, EndLine: end } = params
  if (typeof start === 'number' && Number.isInteger(start) && start >= 1) {
    if (typeof end !== 'number' || !Number.isInteger(end) || end < start) return `从第 ${start} 行`
    return `第 ${start}${end > start ? `–${end}` : ''} 行`
  }
  const parts = [
    typeof params.offset === 'number' && Number.isInteger(params.offset) ? `偏移 ${params.offset}` : null,
    typeof params.limit === 'number' && Number.isInteger(params.limit) ? `读取上限 ${params.limit}` : null,
    typeof params.pages === 'string' && params.pages.trim() ? `页码 ${params.pages}` : null,
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : undefined
}

const taskActionLabels: Record<string, string> = {
  status: '查询状态',
  list: '列出任务',
  kill: '终止任务',
}

const callStatusLabels: Record<ItemStatus, string> = {
  running: '调用中',
  done: '调用完成',
  failed: '调用失败',
  declined: '调用取消',
}

function taskStatusLabel(status: string) {
  switch (status.toUpperCase()) {
    case 'RUNNING':
    case 'IN_PROGRESS':
      return '运行中'
    case 'DONE':
    case 'COMPLETED':
    case 'SUCCESS':
      return '已完成'
    case 'FAILED':
    case 'ERROR':
      return '失败'
    case 'KILLED':
    case 'CANCELLED':
    case 'CANCELED':
      return '已终止'
    case 'PENDING':
    case 'QUEUED':
      return '等待中'
    default:
      return status
  }
}

export function TaskManagementCard({
  item,
  calls,
  desktop,
  autoCollapse,
}: {
  item: ToolItem
  calls?: ToolItem[]
  desktop: boolean
  autoCollapse: boolean
}) {
  const { action, taskId } = taskRequest(item)
  const results = taskResults(item.output)
  const actionLabel = action ? (taskActionLabels[action] ?? action) : '任务操作'
  const result = results.length === 1 ? results[0] : undefined
  const id = taskId ?? result?.taskId
  const shortId = id?.split('/').at(-1)
  const status = result?.status ? taskStatusLabel(result.status) : action === 'status' ? '任务状态未知' : undefined
  const summary = [
    actionLabel,
    calls && calls.length > 1 ? `${calls.length} 次` : undefined,
    status,
    callStatusLabels[item.status],
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Collapsible
      title="任务管理"
      subtitle={shortId || undefined}
      meta={summary}
      status={autoCollapse ? stepStatus(item) : undefined}
      desktop={desktop}
      autoCollapse={autoCollapse}
    >
      {id && (
        <div className="flex items-center gap-2 px-3.5 py-2 text-xs text-muted-foreground">
          <span className="shrink-0">任务 ID</span>
          <span className="min-w-0 flex-1 break-all font-mono text-foreground">{id}</span>
          <CopyButton getText={() => id} label="复制任务 ID" className="size-6 shrink-0" />
        </div>
      )}
      {results.length > 0 && (
        <div className="space-y-2 border-t border-border px-3.5 py-2.5">
          {results.map((task, index) => (
            <div key={`${task.taskId ?? 'task'}-${index}`} className="space-y-1 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                {task.taskId && <span className="break-all font-mono">{task.taskId.split('/').at(-1)}</span>}
                {task.status && <span className="font-medium text-foreground">{taskStatusLabel(task.status)}</span>}
              </div>
              {task.log && (
                <div className="flex items-center gap-2 text-muted-foreground">
                  <span className="shrink-0">日志</span>
                  <span className="min-w-0 flex-1 break-all font-mono">{task.log}</span>
                  <CopyButton getText={() => task.log || ''} label="复制日志路径" className="size-6 shrink-0" />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="divide-y divide-border border-t border-border">
        {(calls ?? [item]).map((call, index) => (
          <div key={call.id}>
            {calls && calls.length > 1 && (
              <div className="flex items-center gap-2 px-3.5 pt-2.5 text-xs text-muted-foreground">
                <StatusDot status={call.status} />第 {index + 1} 次查询 · {callStatusLabels[call.status]}
              </div>
            )}
            <ToolDetails item={call} />
          </div>
        ))}
      </div>
    </Collapsible>
  )
}

export function PlanUpdateCard({
  item,
  desktop,
  cwd,
  onOpenFile,
  onOpenArtifact,
}: { item: ToolItem; desktop: boolean } & LinkContext) {
  const steps = planUpdateSteps(item.input)
  if (!steps.length) {
    return (
      <Collapsible title="更新计划" status={item.status} desktop={desktop} defaultOpen>
        <ToolDetails item={item} />
      </Collapsible>
    )
  }
  return (
    <div className="space-y-1">
      <PlanCard
        title="更新计划"
        steps={steps}
        cwd={cwd}
        onOpenFile={onOpenFile}
        onReview={onOpenArtifact ? () => onOpenArtifact({ id: 'plan:steps', title: '执行计划清单' }) : undefined}
      />
      {(item.output || item.error || item.status === 'failed') && (
        <Collapsible title="计划更新结果" status={item.status} desktop={desktop}>
          {item.output && <ToolSection label="输出" text={item.output} />}
          {item.error && <ToolSection label="错误" text={item.error} />}
        </Collapsible>
      )}
    </div>
  )
}

export function WebSearchCard({
  item,
  desktop,
  autoCollapse,
}: {
  item: Extract<AgentItem, { kind: 'webSearch' }>
  desktop: boolean
  autoCollapse: boolean
}) {
  // The three shapes the item can take, from the action the backend
  // recorded: a search (possibly of several queries), a page it opened, or
  // a find-in-page. All three used to read "搜索：<query>", which for
  // `open_page` meant printing the URL under the word "search".
  const action = item.action
  const title =
    action?.type === 'open_page'
      ? `打开网页：${action.url ?? item.query}`
      : action?.type === 'find_in_page'
        ? `页内查找：${action.pattern ?? ''}`
        : `搜索：${item.query}`
  const rows = (item.results ?? []).map(searchResultLine).filter((row) => row !== null)
  return (
    <Collapsible
      desktop={desktop}
      autoCollapse={autoCollapse}
      title="搜索"
      subtitle={[
        title,
        action?.type === 'search' && (action.queries?.length ?? 0) > 1 ? action.queries!.join(' · ') : null,
      ]
        .filter(Boolean)
        .join(' · ')}
      status={item.status}
      defaultOpen={rows.length > 0}
    >
      {rows.length > 0 ? (
        <div className="divide-y divide-border">
          {rows.map((row, i) => (
            <div key={i} className="px-3.5 py-2">
              {row.title && <div className="text-[13px] font-medium text-foreground">{row.title}</div>}
              {row.url && <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{row.url}</div>}
              {row.snippet && (
                <div className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{row.snippet}</div>
              )}
            </div>
          ))}
        </div>
      ) : item.output ? (
        <Pre text={item.output} />
      ) : (
        // Deliberately the sentence that was here before. `results` is
        // opaque JSON at the boundary and this machine's recorded sessions
        // have never carried one, so "we could not read it" and "there is
        // nothing to read" must look the same rather than leave a blank.
        <Pre text="（结果已并入模型上下文）" />
      )}
    </Collapsible>
  )
}

export function ToolItemCard({
  item,
  taskCalls,
  desktop,
  autoCollapse,
  cwd,
  onOpenFile,
  onOpenArtifact,
}: {
  item: ToolItem
  taskCalls?: ToolItem[]
  desktop: boolean
  autoCollapse: boolean
} & LinkContext) {
  if (item.name === 'manage_task')
    return <TaskManagementCard item={item} calls={taskCalls} desktop={desktop} autoCollapse={autoCollapse} />
  if (item.name === 'update_steps')
    return (
      <PlanUpdateCard item={item} desktop={desktop} cwd={cwd} onOpenFile={onOpenFile} onOpenArtifact={onOpenArtifact} />
    )
  const rawInput =
    item.input && typeof item.input === 'object' && !Array.isArray(item.input)
      ? (item.input as Record<string, unknown>)
      : null
  const artifactMeta =
    rawInput?.ArtifactMetadata && typeof rawInput.ArtifactMetadata === 'object'
      ? (rawInput.ArtifactMetadata as Record<string, unknown>)
      : null
  const artifactPath =
    typeof rawInput?.Path === 'string'
      ? rawInput.Path
      : typeof rawInput?.file_path === 'string'
        ? rawInput.file_path
        : typeof rawInput?.path === 'string'
          ? rawInput.path
          : undefined
  const artifactContent =
    typeof rawInput?.Content === 'string'
      ? rawInput.Content
      : typeof rawInput?.content === 'string'
        ? rawInput.content
        : undefined
  if (artifactMeta && artifactContent && onOpenArtifact) {
    const fallbackTitle = artifactPath
      ? artifactPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || '交付物'
      : '交付物'
    const headingMatch = /^#\s+(.+)$/m.exec(artifactContent)
    const title = headingMatch ? headingMatch[1].trim().slice(0, 80) : fallbackTitle
    const summary = typeof artifactMeta.Summary === 'string' ? artifactMeta.Summary.trim() : undefined
    const artifactKey = artifactPath ? `artifact:${artifactPath.replace(/\\/g, '/')}` : `artifact:${item.id}`
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-card/65 px-3 py-2.5 text-xs">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <FileText aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium text-foreground">{title}</div>
            {summary && <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">{summary}</div>}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onOpenArtifact({ id: artifactKey, title })}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/18"
        >
          <MessageSquarePlus aria-hidden="true" className="size-3.5" />
          审阅批注
        </button>
      </div>
    )
  }
  const isRead = isReadTool(item)
  const read = isRead ? readFileInput(item.input) : null
  const hasOutput = Boolean(item.output?.trim() || item.error?.trim())
  const separator = read ? Math.max(read.path.lastIndexOf('/'), read.path.lastIndexOf('\\')) : -1
  const subtitle = read
    ? [read.path.slice(separator + 1) || read.path, separator > 0 ? read.path.slice(0, separator) : null]
        .filter(Boolean)
        .join(' · ')
    : [
        item.title && item.title !== item.name && item.title !== item.label ? item.title : null,
        item.label ? null : item.name,
        item.subagentType ? `子代理 ${item.subagentType}` : null,
        item.childCount ? `${item.childCount} 次子调用` : null,
      ]
        .filter(Boolean)
        .join(' · ')
  return (
    <Collapsible
      title={isRead ? '读取文件' : autoCollapse && isSearchTool(item) ? '代码检索' : (item.label ?? '工具')}
      subtitle={subtitle}
      meta={read ? readFileRange(read.params) : undefined}
      monospace={isRead}
      status={autoCollapse ? stepStatus(item) : item.status}
      desktop={desktop}
      autoCollapse={autoCollapse}
    >
      {isRead && !autoCollapse ? (
        hasOutput ? (
          <div className="divide-y divide-border">
            {item.output?.trim() && <Pre text={item.output} />}
            {item.error?.trim() && <ToolSection label="错误" text={item.error} />}
          </div>
        ) : null
      ) : (
        <ToolDetails item={item} />
      )}
    </Collapsible>
  )
}
