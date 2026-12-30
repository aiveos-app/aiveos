import {
  deriveMemoTitle,
  memoTargetKey,
  type MemoItem,
  type MemoTarget,
  type MemoTargetSnapshot,
  type MemoTargetType,
} from '@aiveos/protocol'
import { Check, Folder, MessageCircleMore, Server, NotebookPen } from 'lucide-react'
import { requestComposerInsert } from '../../lib/composerBridge'
import { shortPath } from '../../lib/format'
import { useMemoTargetCount } from '../../lib/memos'

export function handleMemoSaveShortcut(event: React.KeyboardEvent, save: () => void) {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 's') return
  event.preventDefault()
  if (!event.repeat && !event.nativeEvent.isComposing) save()
}

export interface MemoTargetVisualMeta {
  label: string
  icon: typeof Server
  badgeClass: string
  chipClass: string
  dotClass: string
  barClass: string
  textClass: string
  underlineClass: string
}

export const MEMO_TARGET_META: Record<MemoTargetType, MemoTargetVisualMeta> = {
  session: {
    label: '会话',
    icon: MessageCircleMore,
    badgeClass: 'border-violet-500/35 bg-violet-500/12 text-violet-300',
    chipClass: 'bg-violet-500/14 text-violet-300',
    dotClass: 'bg-violet-400',
    barClass: 'bg-violet-400',
    textClass: 'text-violet-300',
    underlineClass: 'after:bg-violet-400',
  },
  project: {
    label: '项目',
    icon: Folder,
    badgeClass: 'border-amber-500/35 bg-amber-500/12 text-amber-300',
    chipClass: 'bg-amber-500/14 text-amber-300',
    dotClass: 'bg-amber-400',
    barClass: 'bg-amber-400',
    textClass: 'text-amber-300',
    underlineClass: 'after:bg-amber-400',
  },
  runner: {
    label: '机器',
    icon: Server,
    badgeClass: 'border-sky-500/35 bg-sky-500/12 text-sky-300',
    chipClass: 'bg-sky-500/14 text-sky-300',
    dotClass: 'bg-sky-400',
    barClass: 'bg-sky-400',
    textClass: 'text-sky-300',
    underlineClass: 'after:bg-sky-400',
  },
  global: {
    label: '全局',
    icon: NotebookPen,
    badgeClass: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300',
    chipClass: 'bg-emerald-500/14 text-emerald-300',
    dotClass: 'bg-emerald-400',
    barClass: 'bg-emerald-400',
    textClass: 'text-emerald-300',
    underlineClass: 'after:bg-emerald-400',
  },
}

export function resolveMemoTargetLabel(
  target: MemoTarget,
  snapshot?: MemoTargetSnapshot,
  runnerName?: (id?: string) => string | undefined,
): string {
  switch (target.type) {
    case 'global':
      return '全局'
    case 'runner':
      return runnerName?.(target.runnerId) || snapshot?.runnerName || target.runnerId
    case 'project': {
      const folder =
        snapshot?.projectName || target.projectPath.split(/[\\/]/).filter(Boolean).pop() || target.projectPath
      const host = runnerName?.(target.runnerId) || snapshot?.runnerName
      return host && host !== 'local' ? `${host} / ${folder}` : folder
    }
    case 'session':
      return snapshot?.sessionTitle || `会话 ${target.sessionId.slice(0, 8)}`
  }
}

export function resolveMemoTargetTitleAttr(
  target: MemoTarget,
  snapshot?: MemoTargetSnapshot,
  runnerName?: (id?: string) => string | undefined,
): string {
  switch (target.type) {
    case 'global':
      return '全局备忘录'
    case 'runner':
      return `机器 · ${runnerName?.(target.runnerId) || snapshot?.runnerName || target.runnerId}`
    case 'project':
      return `项目 · ${runnerName?.(target.runnerId) || snapshot?.runnerName || target.runnerId} · ${target.projectPath}`
    case 'session':
      return [
        '会话',
        snapshot?.sessionTitle || target.sessionId,
        runnerName?.(target.runnerId) || snapshot?.runnerName || target.runnerId,
        snapshot?.projectPath ? shortPath(snapshot.projectPath, 2) : undefined,
      ]
        .filter(Boolean)
        .join(' · ')
  }
}

export function MemoTargetOption({
  type,
  label,
  selected,
  onSelect,
}: {
  type: MemoTargetType
  label?: string
  selected: boolean
  onSelect: () => void
}) {
  const meta = MEMO_TARGET_META[type]
  const Icon = meta.icon
  return (
    <button
      type="button"
      title={label && !label.startsWith(meta.label) ? `${meta.label} · ${label}` : (label ?? meta.label)}
      aria-pressed={selected}
      onClick={onSelect}
      className={`inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current ${
        label ? 'h-9 sm:h-8 sm:max-w-72' : 'h-7'
      } ${
        selected
          ? `${meta.badgeClass} font-medium ring-1 ring-current/50`
          : `${meta.textClass} border-current/20 hover:border-current/50 hover:bg-current/5`
      }`}
    >
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate">{label ?? meta.label}</span>
      {label && <Check aria-hidden="true" className={`ml-auto size-3.5 shrink-0 ${selected ? '' : 'invisible'}`} />}
    </button>
  )
}

export function MemoTargetBadge({
  target,
  snapshot,
  runnerName,
  onClick,
  compact = false,
}: {
  target: MemoTarget
  snapshot?: MemoTargetSnapshot
  runnerName?: (id?: string) => string | undefined
  onClick?: () => void
  compact?: boolean
}) {
  const meta = MEMO_TARGET_META[target.type]
  const Icon = meta.icon
  const label = resolveMemoTargetLabel(target, snapshot, runnerName)
  const title = resolveMemoTargetTitleAttr(target, snapshot, runnerName)
  const baseClass = `inline-flex max-w-full min-w-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] leading-tight font-medium ${meta.badgeClass} ${
    compact ? 'max-w-[140px]' : 'max-w-[200px]'
  }`

  if (onClick && target.type !== 'global') {
    return (
      <button
        type="button"
        title={`${title}（点击定位）`}
        onClick={(e) => {
          e.stopPropagation()
          onClick()
        }}
        className={`${baseClass} cursor-pointer transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-ring`}
      >
        <Icon aria-hidden="true" className="size-2.5 shrink-0" strokeWidth={1.8} />
        <span className="truncate">{label}</span>
      </button>
    )
  }

  return (
    <span title={title} className={baseClass}>
      <Icon aria-hidden="true" className="size-2.5 shrink-0" strokeWidth={1.8} />
      <span className="truncate">{label}</span>
    </span>
  )
}

export function MemoCountBadge({
  target,
  label,
  onClick,
}: {
  target: MemoTarget
  label?: string
  onClick?: () => void
}) {
  const key = memoTargetKey(target)
  const { total } = useMemoTargetCount(key)
  if (total === 0) return null
  const title = label ? `${label} · ${total} 条备忘录` : `${total} 条备忘录`

  if (!onClick) {
    return (
      <span
        title={title}
        className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1 py-0.5 text-[10px] leading-none font-medium text-amber-300 tabular-nums"
      >
        <NotebookPen aria-hidden="true" className="size-2.5" strokeWidth={1.8} />
        {total}
      </span>
    )
  }

  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1 py-0.5 text-[10px] leading-none font-medium text-amber-300 tabular-nums transition-colors hover:bg-amber-500/25 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <NotebookPen aria-hidden="true" className="size-2.5" strokeWidth={1.8} />
      {total}
    </button>
  )
}

export interface MemoCardTaskPreview {
  index: number
  checked: boolean
  text: string
}

const FENCE_RE = /^\s*(`{3,}|~{3,})/
const TASK_RE = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s+/, '')
    .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~|\*|_)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function extractCardPreview(
  content: string,
  explicitTitle?: string,
): {
  title: string
  tasks: MemoCardTaskPreview[]
  snippet: string
} {
  const title = deriveMemoTitle(content, explicitTitle)
  const tasks: MemoCardTaskPreview[] = []
  const snippetLines: string[] = []
  let taskIndex = 0
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  let skippedFirstTitleLine = Boolean(explicitTitle?.trim())

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    const fence = FENCE_RE.exec(trimmed)
    if (fence) {
      const marker = fence[1]
      if (!inFence) {
        inFence = true
        fenceChar = marker[0]
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false
      }
      continue
    }
    if (inFence) continue
    if (!trimmed) continue

    const taskMatch = TASK_RE.exec(trimmed)
    if (taskMatch) {
      const cleanTask = stripInlineMarkdown(taskMatch[2])
      if (tasks.length < 3) {
        tasks.push({ index: taskIndex, checked: taskMatch[1] !== ' ', text: cleanTask })
      }
      if (snippetLines.length < 2 && cleanTask && skippedFirstTitleLine) {
        snippetLines.push(cleanTask)
      }
      taskIndex += 1
      if (!skippedFirstTitleLine) skippedFirstTitleLine = true
      continue
    }

    if (!skippedFirstTitleLine) {
      skippedFirstTitleLine = true
      continue
    }
    if (snippetLines.length < 2) {
      const clean = stripInlineMarkdown(trimmed)
      if (clean) snippetLines.push(clean)
    }
  }

  return { title, tasks, snippet: snippetLines.join(' · ') }
}

export function insertMemoToComposer(
  memo: Pick<MemoItem, 'title' | 'content' | 'target'>,
  activeContext?: { runnerId?: string; cwd?: string; threadId?: string },
): boolean {
  const heading = memo.title?.trim() ? `### ${memo.title.trim()}\n\n` : ''
  const text = `${heading}${memo.content.trim()}`.trim()
  if (!text) return false
  return requestComposerInsert({
    text,
    runnerId: activeContext?.runnerId ?? (memo.target.type !== 'global' ? memo.target.runnerId : undefined),
    cwd: activeContext?.cwd ?? (memo.target.type === 'project' ? memo.target.projectPath : undefined),
    threadId: activeContext?.threadId ?? (memo.target.type === 'session' ? memo.target.sessionId : undefined),
  })
}
