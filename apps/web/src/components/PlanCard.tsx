import type { PlanStep } from '@aiveos/protocol'
import { Check, ChevronRight, CircleDashed, ListChecks, LoaderCircle, MessageSquarePlus } from 'lucide-react'
import { parsePlanSteps } from '../lib/plan'
import Markdown, { type MarkdownProps } from './Markdown'

type PlanCardProps = Pick<MarkdownProps, 'cwd' | 'onOpenFile'> & {
  steps?: (Omit<PlanStep, 'status'> & { status: PlanStep['status'] | 'unknown' })[]
  title?: string
  text?: string
  collapsible?: boolean
  compact?: boolean
  onReview?: () => void
}

/** Shared presentation for streamed plans and plan snapshots in the transcript. */
export default function PlanCard({
  steps,
  title = '执行计划',
  text,
  collapsible = false,
  compact = false,
  onReview,
  cwd,
  onOpenFile,
}: PlanCardProps) {
  const tasks = steps ?? (text !== undefined ? parsePlanSteps(text) : null)
  const completed = tasks?.filter((step) => step.status === 'completed').length ?? 0
  const total = tasks?.length ?? 0
  const header = (
    <>
      <ListChecks aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} />
      <span className="min-w-0 flex-1 font-medium text-foreground/90">{title}</span>
      {total > 0 && (
        <span className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums text-muted-foreground">
          <span
            className="h-1.5 w-12 overflow-hidden rounded-full bg-secondary"
            role="progressbar"
            aria-label="计划完成进度"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={completed}
          >
            <span
              className="block h-full rounded-full bg-success transition-all"
              style={{ width: `${(completed / total) * 100}%` }}
            />
          </span>
          {completed}/{total}
        </span>
      )}
      {onReview && (
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onReview()
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/18"
        >
          <MessageSquarePlus aria-hidden="true" className="size-3" />
          审阅批注
        </button>
      )}
    </>
  )
  const body = tasks?.length ? (
    <ol className={`list-none space-y-0.5 ${compact ? 'px-2 py-1' : 'px-3 pb-3 pt-1'}`}>
      {tasks.map((task, index) => (
        <li
          key={`${index}-${task.step}`}
          className={`flex min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-[13px] leading-relaxed ${task.status === 'inProgress' ? 'bg-primary/6 text-foreground' : task.status === 'completed' ? 'text-muted-foreground' : 'text-foreground/80'}`}
        >
          {task.status === 'completed' ? (
            <span
              className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-success/15 text-success"
              title="已完成"
            >
              <Check aria-hidden="true" className="size-3" strokeWidth={2.3} />
              <span className="sr-only">已完成</span>
            </span>
          ) : task.status === 'inProgress' ? (
            <span className="mt-0.5 shrink-0 text-primary" title="进行中">
              <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" strokeWidth={1.8} />
              <span className="sr-only">进行中</span>
            </span>
          ) : (
            <span
              className="mt-0.5 shrink-0 text-muted-foreground/55"
              title={task.status === 'unknown' ? '未知' : '待处理'}
            >
              <CircleDashed aria-hidden="true" className="size-4" strokeWidth={1.6} />
              <span className="sr-only">{task.status === 'unknown' ? '未知' : '待处理'}</span>
            </span>
          )}
          <div
            className={`plan-markdown min-w-0 flex-1 wrap-break-word ${task.status === 'completed' ? 'line-through decoration-muted-foreground/40' : ''}`}
          >
            <Markdown text={task.step} cwd={cwd} onOpenFile={onOpenFile} />
          </div>
        </li>
      ))}
    </ol>
  ) : text?.trim() ? (
    <div className="plan-markdown px-4 pb-3">
      <Markdown text={text} cwd={cwd} onOpenFile={onOpenFile} />
    </div>
  ) : null
  const headerClass = 'flex min-h-9 min-w-0 items-center gap-2 px-3 text-xs'
  const cardClass = 'min-w-0 overflow-hidden rounded-lg border border-border/80 bg-card/45'
  if (collapsible) {
    return (
      <details className={`group ${cardClass}`}>
        <summary
          className={`${headerClass} cursor-pointer list-none hover:bg-secondary/40 [&::-webkit-details-marker]:hidden`}
        >
          <ChevronRight
            aria-hidden="true"
            className="size-3 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
          />
          {header}
        </summary>
        <div className="scroll-y max-h-48">{body}</div>
      </details>
    )
  }
  return (
    <section aria-label={title} className={cardClass}>
      <div className={headerClass}>{header}</div>
      {body}
    </section>
  )
}
