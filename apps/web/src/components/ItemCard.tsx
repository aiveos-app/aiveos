import { memo, useState } from 'react'
import type { AgentItem, ItemStatus } from '@aiveos/protocol'
import Markdown, { type MarkdownProps } from './Markdown'
import DiffView from './DiffView'
import ImageViewer from './ImageViewer'
import { useRunnerApi } from '../lib/api'
import { formatClock, formatTokens, shortPath } from '../lib/format'
import CopyButton from './CopyButton'
import { planUpdateSteps, taskRequest, taskResults, type ToolItem } from '../lib/agyToolCards'
import PlanCard from './PlanCard'
import { ArrowRight, ChevronRight } from 'lucide-react'
import { conversationTargetLabel } from '../lib/conversation'
import ProviderIcon from './ProviderIcon'
import {
  commandStepKind,
  isReadTool,
  isSearchTool,
  readFileInput,
  readGroupSummary,
  stepStatus,
} from '../lib/processSteps'

const statusDot: Record<ItemStatus, string> = {
  running: 'bg-warning animate-pulse',
  done: 'bg-success',
  failed: 'bg-destructive',
  declined: 'bg-muted-foreground',
}

function StatusDot({ status }: { status: ItemStatus }) {
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${statusDot[status]}`} />
}

/**
 * Everything a message body needs beyond its text: the session cwd (what its
 * relative links are relative to) and where a file reference should open.
 */
type LinkContext = Pick<MarkdownProps, 'cwd' | 'onOpenFile'>

export function Collapsible({
  title,
  subtitle,
  meta,
  status,
  defaultOpen = false,
  desktop = false,
  monospace = false,
  autoCollapse = false,
  wrapTitle = false,
  children,
}: {
  title: string
  subtitle?: string
  meta?: string
  status?: ItemStatus
  defaultOpen?: boolean
  desktop?: boolean
  monospace?: boolean
  autoCollapse?: boolean
  wrapTitle?: boolean
  children?: React.ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  const [autoOpen, setAutoOpen] = useState(false)
  const failed = status === 'failed'
  const hasDetails = Boolean(children)
  const Header = hasDetails ? 'button' : 'div'
  const expanded = hasDetails && (autoCollapse ? autoOpen : open)
  const stacked = !desktop || monospace || meta !== undefined
  if (autoCollapse) {
    const summaryMeta =
      meta || (status === 'running' ? '进行中' : failed ? '失败' : status === 'declined' ? '已取消' : undefined)
    return (
      <div
        className={`min-w-0 overflow-hidden rounded-md border ${failed ? 'border-destructive/45 bg-destructive/5' : 'border-border/70 bg-card/35'}`}
      >
        <Header
          type={hasDetails ? 'button' : undefined}
          aria-expanded={hasDetails ? expanded : undefined}
          onClick={hasDetails ? () => setAutoOpen((value) => !value) : undefined}
          className={`flex min-h-8 w-full min-w-0 items-center gap-2 px-2.5 py-1 text-left ${hasDetails ? 'hover:bg-secondary/60' : ''}`}
        >
          {status && <StatusDot status={status} />}
          <span
            title={title}
            className={`min-w-0 text-xs font-medium ${wrapTitle ? 'wrap-anywhere leading-4 tabular-nums' : 'truncate'} ${subtitle ? 'shrink-0 max-w-[45%]' : 'flex-1'} ${failed ? 'text-destructive' : status === 'running' ? 'aive-text-shimmer' : 'text-foreground/85'}`}
          >
            {title}
          </span>
          {subtitle && (
            <span
              className={`min-w-0 flex-1 truncate text-[11px] text-muted-foreground ${monospace ? 'font-mono' : ''}`}
              title={subtitle}
            >
              {subtitle}
            </span>
          )}
          {summaryMeta && (
            <span
              className="max-w-[55%] shrink-0 truncate text-[11px] tabular-nums text-muted-foreground"
              title={summaryMeta}
            >
              {summaryMeta}
            </span>
          )}
          {hasDetails && (
            <ChevronRight
              aria-hidden="true"
              className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`}
            />
          )}
        </Header>
        {expanded && <div className="border-t border-border bg-secondary/55">{children}</div>}
      </div>
    )
  }
  return (
    <div
      className={
        desktop
          ? 'overflow-hidden rounded-lg border border-border bg-card/50'
          : 'overflow-hidden rounded-xl border border-border bg-card shadow-sm'
      }
    >
      <Header
        type={hasDetails ? 'button' : undefined}
        aria-expanded={hasDetails ? expanded : undefined}
        onClick={hasDetails ? () => setOpen((v) => !v) : undefined}
        className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left ${desktop ? 'workbench-tool-header min-h-11' : 'min-h-11'} ${hasDetails ? (desktop ? 'active:bg-secondary hover:bg-secondary/70' : 'tap active:bg-secondary') : ''}`}
      >
        <div className={`flex min-w-0 flex-1 ${stacked ? 'flex-col gap-1' : 'items-center gap-3'}`}>
          <div
            className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 ${stacked ? '' : 'max-w-[60%] shrink-0'}`}
          >
            <div className="flex min-w-0 max-w-full items-center gap-2">
              {status && <StatusDot status={status} />}
              <span
                className={`min-w-0 wrap-anywhere text-sm font-medium leading-5 ${status === 'running' ? 'aive-text-shimmer' : 'text-foreground'}`}
                title={title}
              >
                {title}
              </span>
            </div>
            {meta && (
              <span className="min-w-0 wrap-anywhere text-xs leading-5 tabular-nums text-muted-foreground">{meta}</span>
            )}
          </div>
          {subtitle && (
            <span
              className={`block min-w-0 truncate text-xs leading-5 text-muted-foreground ${stacked && status ? 'pl-4' : ''} ${monospace ? 'font-mono' : ''}`}
              title={subtitle}
            >
              {subtitle}
            </span>
          )}
        </div>
        {hasDetails && (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${expanded ? 'rotate-90' : ''}`}
          >
            <path d="M9 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </Header>
      {expanded && <div className="border-t border-border bg-secondary">{children}</div>}
    </div>
  )
}

function Pre({ text }: { text: string }) {
  if (!text.trim()) return <div className="px-3.5 py-2.5 text-[12px] text-muted-foreground/70">（无输出）</div>
  return (
    <pre className="scroll-x max-h-80 px-3.5 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre text-foreground/90">
      {text}
    </pre>
  )
}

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

/** Tool input is JSON-decoded already; a bare string should not get quotes. */
function show(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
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

function ToolSection({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <div className="px-3.5 pt-2.5 text-xs font-medium text-muted-foreground">{label}</div>
      <Pre text={text} />
    </div>
  )
}

function ToolDetails({ item }: { item: ToolItem }) {
  if (item.input === undefined && !item.output && !item.error) return <Pre text="" />
  return (
    <div className="divide-y divide-border">
      {item.input !== undefined && <ToolSection label="参数" text={show(item.input)} />}
      {item.output && <ToolSection label="输出" text={item.output} />}
      {item.error && <ToolSection label="错误" text={item.error} />}
    </div>
  )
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

function TaskManagementCard({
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

function PlanUpdateCard({ item, desktop, cwd, onOpenFile }: { item: ToolItem; desktop: boolean } & LinkContext) {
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
      <PlanCard title="更新计划" steps={steps} cwd={cwd} onOpenFile={onOpenFile} />
      {(item.output || item.error || item.status === 'failed') && (
        <Collapsible title="计划更新结果" status={item.status} desktop={desktop}>
          {item.output && <ToolSection label="输出" text={item.output} />}
          {item.error && <ToolSection label="错误" text={item.error} />}
        </Collapsible>
      )}
    </div>
  )
}

const ItemCard = memo(function ItemCard({
  item,
  taskCalls,
  streamText,
  sentAt,
  desktop = false,
  autoCollapse = false,
  cwd,
  onOpenFile,
}: {
  item: AgentItem
  taskCalls?: ToolItem[]
  streamText?: string
  /** When this turn's prompt was sent, for the clock under a user bubble. */
  sentAt?: number | null
  desktop?: boolean
  autoCollapse?: boolean
} & LinkContext) {
  const { imageUrl } = useRunnerApi()
  switch (item.kind) {
    case 'message':
      return item.role === 'user' ? (
        // A column with `items-end` rather than a right-justified row: the
        // timestamp and copy action sit under the bubble, on its trailing
        // edge, without stretching the bubble to the full width.
        <div className="my-1 flex min-w-0 flex-col items-end">
          <div
            className={`max-w-[85%] wrap-break-word rounded-2xl rounded-tr-xs border border-white/10 bg-[#22242d] px-4 py-2.5 leading-relaxed whitespace-pre-wrap text-foreground shadow-sm ${desktop ? 'text-sm' : 'text-[15px]'}`}
          >
            {/* Images above the text, matching the order both agents record
                them in — the picture is what the caption is about. */}
            {item.images?.length ? (
              <div className={item.text ? 'mb-2 flex flex-col gap-2' : 'flex flex-col gap-2'}>
                {item.images.map((token) => (
                  <ImageViewer
                    key={token}
                    src={imageUrl(token)}
                    /* Capped by WIDTH for landscape and by viewport height for
                       portrait. A fixed pixel cap is the wrong shape here: the
                       most likely attachment from a phone is a portrait
                       screenshot, and `max-h-64` renders one 1170x2532 at
                       118px wide — a sliver. Landscape and wide shots are
                       width-bound either way, so this only affects the case
                       that needs it. `dvh` rather than `vh` so the collapsing
                       mobile URL bar does not overflow the cap. */
                    className="max-h-[50dvh] w-auto max-w-full rounded-lg border border-white/10 object-contain"
                  />
                ))}
              </div>
            ) : null}
            {item.text}
          </div>
          {(sentAt || item.text) && (
            <div className="mt-1 flex items-center gap-1 pr-0.5">
              {sentAt ? (
                <span className="text-[10px] leading-none text-muted-foreground/70">{formatClock(sentAt)}</span>
              ) : null}
              {/* Nothing to copy for an image-only prompt; the button would be a
                no-op, so it is not drawn. */}
              {item.text ? (
                // No className override: the default is the same button the
                // turn's copy action uses, so the two read as one control even
                // though one sits under a bubble and the other under a turn.
                <CopyButton getText={() => item.text} label="复制消息" />
              ) : null}
            </div>
          )}
        </div>
      ) : (
        <div className="text-foreground">
          <Markdown text={item.text} cwd={cwd} onOpenFile={onOpenFile} />
        </div>
      )

    case 'reasoning': {
      const summaryText = item.summary.join('\n\n')
      const contentText = item.content.join('\n\n')
      const storedText = (summaryText + '\n\n' + contentText).trim()
      // During a live turn the started item is intentionally empty. Put the
      // delta buffer inside this card so expanding it never shows “无输出”.
      const totalText = streamText?.trim() || storedText
      const sectionCount = streamText?.trim() ? 1 : item.summary.length + item.content.length
      // Historical turns created without reasoning summaries cannot be
      // reconstructed. Omit their empty placeholder instead of showing a
      // permanently stuck “思考中” card.
      if (!totalText) return null
      return (
        <Collapsible
          title={autoCollapse && streamText !== undefined ? '思考中' : '思考过程'}
          subtitle={`${sectionCount} 段 · ${totalText.length} 字`}
          desktop={desktop}
          autoCollapse={autoCollapse}
          status={autoCollapse ? (streamText !== undefined ? 'running' : 'done') : undefined}
        >
          <Pre text={totalText} />
        </Collapsible>
      )
    }

    case 'command': {
      const status = autoCollapse ? (stepStatus(item) ?? item.status) : item.status
      const kind = autoCollapse ? commandStepKind(item) : 'command'
      const result =
        item.exitCode != null && status !== 'running'
          ? `${autoCollapse ? 'Exit' : 'exit'} ${item.exitCode}`
          : { running: '执行中', done: '已完成', failed: '执行失败', declined: '已取消' }[status]
      const duration = item.durationMs != null ? ` · ${(item.durationMs / 1000).toFixed(1)}s` : ''
      return (
        <Collapsible
          title={
            kind === 'read'
              ? status === 'done'
                ? readGroupSummary([item])
                : '读取文件'
              : kind === 'search'
                ? '代码检索'
                : '命令'
          }
          desktop={desktop}
          autoCollapse={autoCollapse}
          monospace
          meta={`${result}${duration}`}
          subtitle={item.command || item.cwd || undefined}
          status={status}
        >
          {item.cwd && (
            <div className="wrap-anywhere border-b border-border px-3.5 py-2.5 font-mono text-xs leading-relaxed text-muted-foreground">
              {item.cwd}
            </div>
          )}
          {item.command && (
            <pre className="wrap-anywhere border-b border-border px-3.5 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">
              {item.command}
            </pre>
          )}
          <Pre text={autoCollapse && streamText !== undefined ? streamText : item.output} />
        </Collapsible>
      )
    }

    case 'fileChange': {
      const paths = item.changes.map((change) => (item.label ? shortPath(change.path) : change.path))
      return (
        <Collapsible
          title={item.label ?? '修改'}
          desktop={desktop}
          autoCollapse={autoCollapse}
          monospace
          meta={`${paths.length} 个文件`}
          subtitle={paths.join(', ')}
          status={item.status}
        >
          <DiffView changes={item.changes} onOpenFile={onOpenFile} />
        </Collapsible>
      )
    }

    case 'mcpTool':
      return (
        <Collapsible
          title="MCP"
          subtitle={`${item.server} · ${item.tool}`}
          status={autoCollapse ? stepStatus(item) : item.status}
          desktop={desktop}
          autoCollapse={autoCollapse}
        >
          <Pre text={JSON.stringify({ arguments: item.args, result: item.result, error: item.error }, null, 2)} />
        </Collapsible>
      )

    case 'webSearch': {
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
                  {row.url && (
                    <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{row.url}</div>
                  )}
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

    case 'plan':
      return <PlanCard text={item.text} cwd={cwd} onOpenFile={onOpenFile} />

    // One line, not a card with a chevron: there is nothing behind it to open —
    // Codex sends no detail at all and Claude sends two numbers. What matters
    // is that the user can SEE that the conversation was summarized, because
    // everything before it is no longer in the agent's context.
    case 'agentSwitch':
      return (
        <div className="flex flex-wrap items-center justify-center gap-1.5 border-y border-border/70 py-2 text-xs text-muted-foreground">
          <ProviderIcon provider={item.from.provider} className="size-3.5" />
          <span>{conversationTargetLabel(item.from)}</span>
          <ArrowRight aria-label="切换到" className="size-3" />
          <ProviderIcon provider={item.to.provider} className="size-3.5" />
          <span className="font-medium text-foreground">{conversationTargetLabel(item.to)}</span>
        </div>
      )

    case 'compaction': {
      const detail = [
        item.trigger === 'manual' ? '手动' : item.trigger === 'auto' ? '自动' : null,
        item.preTokens !== undefined
          ? item.postTokens !== undefined
            ? `${formatTokens(item.preTokens)} → ${formatTokens(item.postTokens)}`
            : `${formatTokens(item.preTokens)}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ')
      return (
        <div className="flex items-center gap-2.5">
          <span className="h-px flex-1 bg-border" />
          <span className="shrink-0 text-[11px] text-muted-foreground">上下文已压缩{detail && `（${detail}）`}</span>
          <span className="h-px flex-1 bg-border" />
        </div>
      )
    }

    // An image the AGENT produced (`imageView`), which arrives with its own URL
    // rather than a store token — see `ImageViewer` for why the two are not
    // unified.
    case 'image':
      return <ImageViewer src={item.url} className="max-w-full rounded-lg" />

    case 'retry':
      return (
        <details className="rounded-lg border border-warning/40 bg-warning/5 px-3 py-2 text-[13px] text-muted-foreground">
          <summary className="cursor-pointer text-warning">自动重试记录（{item.attempts.length} 次）</summary>
          <ol className="mt-2 space-y-2">
            {item.attempts.map((attempt, i) => (
              <li key={i} className="break-words whitespace-pre-wrap">
                <div>
                  第 {attempt.attempt ?? i + 1} 次{attempt.maxRetries ? ` / 最多 ${attempt.maxRetries} 次` : ''}
                  {typeof attempt.delayMs === 'number' ? ` · 等待 ${Math.ceil(attempt.delayMs / 1000)} 秒` : ''}
                  {attempt.at ? ` · ${new Date(attempt.at).toLocaleTimeString()}` : ''}
                </div>
                <div>{attempt.message}</div>
              </li>
            ))}
          </ol>
        </details>
      )

    case 'error':
      if (autoCollapse) {
        return (
          <Collapsible title="执行出错" status="failed" desktop={desktop} autoCollapse>
            <Pre text={item.message} />
          </Collapsible>
        )
      }
      return (
        <div
          role="alert"
          className="break-words whitespace-pre-wrap rounded-lg border border-destructive/60 bg-destructive/15 px-3 py-2 text-[13px] text-destructive"
        >
          <div className="font-medium">执行出错</div>
          <div>{item.message}</div>
        </div>
      )

    // Generic fallback for tools with no dedicated card. Without this case the
    // item falls to `default: return null` and the card silently vanishes —
    // the turn looks stalled with nothing to explain why.
    case 'tool': {
      if (item.name === 'manage_task')
        return <TaskManagementCard item={item} calls={taskCalls} desktop={desktop} autoCollapse={autoCollapse} />
      if (item.name === 'update_steps')
        return <PlanUpdateCard item={item} desktop={desktop} cwd={cwd} onOpenFile={onOpenFile} />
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

    default:
      return null
  }
})

export default ItemCard
