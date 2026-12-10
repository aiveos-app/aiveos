import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { BookOpen, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { runnerPath } from '../lib/runner'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'

const memoryTypes: Record<string, string> = {
  semantic: '事实',
  episodic: '事件',
  preference: '偏好',
  decision: '决策',
  lesson: '经验',
  procedural: '流程',
}

const eventTitles: Record<string, string> = {
  'Explicit user correction': '用户纠正',
  'Explicit user decision': '项目决定',
  'Test exit status': '测试结果',
  'Turn failed': '任务失败',
  'Session compacted': '会话摘要',
  'User prompt': '用户消息',
  'Tool activity': '工具操作',
  'Assistant reply': 'Agent 回复',
}

export const memoryTypeLabel = (type: string) => memoryTypes[type] ?? type
export const memoryTitle = (title: string) => eventTitles[title] ?? title

export function memorySessionHref(runnerId: string, sessionId: string) {
  const path = `/chat/${encodeURIComponent(sessionId)}`
  return runnerId === 'local'
    ? `${path}?${new URLSearchParams({ runner: runnerId, thread: sessionId })}`
    : runnerPath(path, runnerId)
}

export function memoryReferenceHref(reference: string) {
  const match = /^aiveos:\/\/runner\/([a-zA-Z0-9_-]{1,64})\/[^/]+\/([^/#]+)(?:[/#]|$)/.exec(reference)
  if (!match) return
  try {
    return memorySessionHref(match[1], decodeURIComponent(match[2]))
  } catch {
    return
  }
}

const statusStyle: Record<string, string> = {
  active: 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-300',
  candidate: 'bg-amber-500/14 text-amber-800 dark:text-amber-300',
  published: 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-300',
  approved: 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-300',
}

export function MemoryStatus({ status, label }: { status: string; label: string }) {
  return (
    <span
      className={
        'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ' +
        (statusStyle[status] ?? 'bg-muted text-muted-foreground')
      }
    >
      {label}
    </span>
  )
}

export function MemoryDisclosure({
  title,
  children,
  icon,
  open,
  description,
}: {
  title: string
  children: ReactNode
  icon?: ReactNode
  open?: boolean
  description?: string
}) {
  return (
    <details
      className="rounded-md border border-border/70 bg-background/45 [&[open]>summary>svg:last-child]:rotate-180"
      open={open}
    >
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md px-3 py-2 text-sm font-medium outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        {icon}
        <span className="grid min-w-0 flex-1 gap-1 break-words">
          <span>{title}</span>
          {description && <span className="text-xs font-normal leading-5 text-muted-foreground">{description}</span>}
        </span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform" />
      </summary>
      <div className="grid min-w-0 gap-3 border-t border-border/60 p-3">{children}</div>
    </details>
  )
}

export function MemoryEmpty({ title, description }: { title: string; description: string }) {
  return (
    <div className="grid justify-items-center gap-2 p-7 text-center">
      <BookOpen aria-hidden="true" className="mb-1 size-5 text-muted-foreground" />
      <p className="font-medium">{title}</p>
      <p className="max-w-xs text-sm leading-relaxed text-muted-foreground">{description}</p>
    </div>
  )
}

export const memoryPageSize = 20

export function memoryPageCount(total: number) {
  return Math.ceil(total / memoryPageSize)
}

export function MemoryPagination({
  label,
  index,
  hasNext,
  total,
  disabled,
  onChange,
}: {
  label: string
  index: number
  hasNext: boolean
  total?: number
  disabled?: boolean
  onChange: (index: number) => void
}) {
  const pageCount = total === undefined ? undefined : memoryPageCount(total)
  if (index === 0 && !hasNext && !pageCount) return null

  return (
    <nav
      aria-label={label}
      className="flex flex-wrap items-center justify-center gap-2 @min-[440px]/memory:justify-end"
    >
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled || index === 0}
        onClick={() => onChange(index - 1)}
      >
        <ChevronLeft aria-hidden="true" />
        上一页
      </Button>
      <span aria-live="polite" className="px-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        第 {index + 1} 页{pageCount ? ` / 共 ${pageCount} 页` : ''}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled || !hasNext}
        onClick={() => onChange(index + 1)}
      >
        下一页
        <ChevronRight aria-hidden="true" />
      </Button>
    </nav>
  )
}

export function MemoryReview({
  busy,
  onDecision,
}: {
  busy: boolean
  onDecision: (decision: 'approve' | 'reject', reason: string) => void
}) {
  const [reason, setReason] = useState('')
  const reasonId = useId()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const decision = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')
    if ((decision === 'approve' || decision === 'reject') && reason.trim()) onDecision(decision, reason.trim())
  }

  return (
    <form className="grid gap-2 rounded-md border border-border/70 bg-muted/25 p-3" onSubmit={submit}>
      <label className="grid gap-1.5 text-sm font-medium" htmlFor={reasonId}>
        审核理由
        <Textarea
          id={reasonId}
          required
          maxLength={500}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          className="min-h-16 bg-background"
          placeholder="说明这条内容是否值得以后复用"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" value="approve" disabled={busy || !reason.trim()}>
          通过审核
        </Button>
        <Button size="sm" variant="outline" type="submit" value="reject" disabled={busy || !reason.trim()}>
          拒绝
        </Button>
      </div>
    </form>
  )
}

export function MemoryDetailTitle({ children }: { children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [])
  return (
    <h4
      ref={title}
      tabIndex={-1}
      className="rounded-sm text-base font-semibold break-words focus-visible:outline-2 focus-visible:outline-ring"
    >
      {children}
    </h4>
  )
}
