import { memo, useCallback, useMemo, useState } from 'react'
import type { FileChange } from '@aiveos/protocol'
import { Check, ChevronRight, ExternalLink, FileDiff, MessageSquarePlus, Send, X } from 'lucide-react'
import type { FileRef } from '../lib/fileLink'
import { formatDiffReviewPrompt, requestComposerInsert } from '../lib/composerBridge'

interface DiffLine {
  kind: 'add' | 'del' | 'hunk' | 'meta' | 'context'
  text: string
  oldLine?: number
  newLine?: number
}

function classify(line: string): DiffLine['kind'] {
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+++') || line.startsWith('---')) return 'meta'
  if (
    line.startsWith('diff ') ||
    line.startsWith('index ') ||
    line.startsWith('new file ') ||
    line.startsWith('deleted file ')
  )
    return 'meta'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'context'
}

function parseDiffLines(text: string): DiffLine[] {
  const rawLines = text.split(/\r?\n/)
  let oldNum = 0
  let newNum = 0
  let inHunk = false
  return rawLines.map((raw) => {
    const kind = classify(raw)
    if (kind === 'hunk') {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
      if (m) {
        oldNum = Number(m[1])
        newNum = Number(m[2])
        inHunk = true
      }
      return { kind, text: raw }
    }
    if (!inHunk || kind === 'meta') return { kind, text: raw }
    if (kind === 'add') return { kind, text: raw, newLine: newNum++ }
    if (kind === 'del') return { kind, text: raw, oldLine: oldNum++ }
    return { kind, text: raw, oldLine: oldNum++, newLine: newNum++ }
  })
}

function resolveDiffFilePath(filePath: string, root?: string): string {
  if (!root || /^([a-zA-Z]:[\\/]|\/)/.test(filePath)) return filePath
  const sep = root.includes('\\') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${sep}${filePath.replace(/^[\\/]+/, '')}`
}

const lineClass: Record<DiffLine['kind'], string> = {
  add: 'bg-success/15 text-success border-l-2 border-success',
  del: 'bg-destructive/15 text-destructive border-l-2 border-destructive',
  hunk: 'bg-primary/15 text-primary border-l-2 border-primary/60 font-semibold',
  meta: 'text-muted-foreground bg-secondary',
  context: 'text-muted-foreground',
}

function DiffBody({
  text,
  filePath,
  root,
  desktop = false,
  onOpenFile,
}: {
  text: string
  filePath?: string
  root?: string
  desktop?: boolean
  onOpenFile?: (ref: FileRef) => void
}) {
  const lines = useMemo<DiffLine[]>(() => parseDiffLines(text), [text])
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null)
  const [comment, setComment] = useState('')
  const [feedback, setFeedback] = useState<string | null>(null)

  const selectable = Boolean(filePath)
  const selMin = selection ? Math.min(selection.start, selection.end) : -1
  const selMax = selection ? Math.max(selection.start, selection.end) : -1

  const handleLineClick = useCallback(
    (index: number, shiftKey: boolean) => {
      if (!selectable) return
      const line = lines[index]
      if (!line || line.kind === 'meta' || line.kind === 'hunk') return
      setFeedback(null)
      setSelection((prev) => {
        if (shiftKey && prev) return { start: prev.start, end: index }
        if (prev && prev.start === index && prev.end === index) return null
        return { start: index, end: index }
      })
    },
    [lines, selectable],
  )

  const submitReview = useCallback(
    (send: boolean) => {
      if (!selection || !filePath || !comment.trim()) return
      const min = Math.min(selection.start, selection.end)
      const max = Math.max(selection.start, selection.end)
      const slice = lines.slice(min, max + 1)
      const startLine = slice.find((l) => l.newLine ?? l.oldLine)?.newLine ?? slice.find((l) => l.oldLine)?.oldLine
      const reversed = [...slice].reverse()
      const endLine = reversed.find((l) => l.newLine ?? l.oldLine)?.newLine ?? reversed.find((l) => l.oldLine)?.oldLine
      const prompt = formatDiffReviewPrompt({
        path: filePath,
        startLine,
        endLine,
        snippet: slice.map((l) => l.text).join('\n'),
        comment,
      })
      const delivered = requestComposerInsert({ text: prompt, send })
      setComment('')
      setSelection(null)
      setFeedback(
        delivered
          ? send
            ? '已发送审查意见给 Agent'
            : '已插入当前对话输入框'
          : '已暂存审查意见，打开任意会话将自动填入',
      )
    },
    [selection, filePath, comment, lines],
  )

  if (!text.trim()) {
    return <div className="px-3 py-2 text-[12px] text-muted-foreground/70">（无差异内容）</div>
  }

  return (
    <div>
      {feedback && (
        <div className="flex items-center justify-between border-b border-border bg-primary/10 px-3 py-1.5 text-xs text-primary">
          <span>{feedback}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setFeedback(null)}
            className="rounded p-0.5 hover:bg-primary/15"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <div
        className={
          desktop ? 'scroll-x font-mono text-xs leading-[1.7]' : 'scroll-x max-h-96 font-mono text-[11px] leading-[1.5]'
        }
      >
        {lines.map((line, i) => {
          const isCodeLine = line.kind !== 'meta' && line.kind !== 'hunk'
          const isSelected = selMin !== -1 && i >= selMin && i <= selMax
          const lineNum = line.newLine ?? line.oldLine
          return (
            <div key={i}>
              <div
                className={`group/line flex items-stretch ${lineClass[line.kind]} ${
                  isSelected ? 'ring-1 ring-inset ring-primary/60 bg-primary/15!' : ''
                }`}
              >
                {selectable && (
                  <button
                    type="button"
                    disabled={!isCodeLine}
                    title={isCodeLine ? '点击批注此行（Shift+点击选择多行）' : undefined}
                    onClick={(e) => handleLineClick(i, e.shiftKey)}
                    className={`flex w-12 shrink-0 select-none items-center justify-end gap-1 border-r border-border/40 px-1.5 text-right text-[10px] text-muted-foreground/70 ${
                      isCodeLine ? 'cursor-pointer hover:bg-primary/15 hover:text-primary' : 'cursor-default'
                    }`}
                  >
                    {isCodeLine && (
                      <MessageSquarePlus
                        aria-hidden="true"
                        className="size-3 shrink-0 opacity-0 transition-opacity group-hover/line:opacity-100"
                      />
                    )}
                    <span className="tabular-nums">{lineNum ?? ''}</span>
                  </button>
                )}
                <div
                  onClick={selectable && isCodeLine ? (e) => handleLineClick(i, e.shiftKey) : undefined}
                  onDoubleClick={
                    onOpenFile && filePath && lineNum
                      ? () => onOpenFile({ path: resolveDiffFilePath(filePath, root), line: lineNum })
                      : undefined
                  }
                  className={`min-w-0 flex-1 whitespace-pre px-3 ${selectable && isCodeLine ? 'cursor-pointer' : ''}`}
                >
                  {line.text || ' '}
                </div>
              </div>
              {selection && i === selMax && filePath && (
                <div className="border-y border-primary/40 bg-card px-3 py-2.5 font-sans text-xs text-foreground">
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span>
                      批注 <code className="font-mono text-foreground">{filePath}</code>
                      {lines[selMin]?.newLine || lines[selMin]?.oldLine
                        ? ` · L${lines[selMin]?.newLine ?? lines[selMin]?.oldLine}${
                            selMax > selMin && (lines[selMax]?.newLine ?? lines[selMax]?.oldLine)
                              ? `-L${lines[selMax]?.newLine ?? lines[selMax]?.oldLine}`
                              : ''
                          }`
                        : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelection(null)
                        setComment('')
                      }}
                      className="rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                      aria-label="取消批注"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                  <textarea
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && comment.trim()) {
                        e.preventDefault()
                        submitReview(true)
                      } else if (e.key === 'Escape') {
                        setSelection(null)
                      }
                    }}
                    rows={2}
                    placeholder="输入修改意见，Ctrl/⌘+Enter 直接发送给 Agent…"
                    className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus:border-primary"
                  />
                  <div className="mt-2 flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={!comment.trim()}
                      onClick={() => submitReview(false)}
                      className="rounded-md border border-border bg-secondary px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-secondary/80 disabled:opacity-40"
                    >
                      插入输入框
                    </button>
                    <button
                      type="button"
                      disabled={!comment.trim()}
                      onClick={() => submitReview(true)}
                      className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
                    >
                      <Send className="size-3" />
                      发送给 Agent
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const changeLabel: Record<FileChange['kind'], string> = {
  add: '新增',
  delete: '删除',
  update: '修改',
}

const DiffView = memo(function DiffView({
  changes,
  root,
  onOpenFile,
}: {
  changes: FileChange[]
  root?: string
  onOpenFile?: (ref: FileRef) => void
}) {
  if (!changes.length) {
    return <div className="px-3 py-2 text-[12px] text-muted-foreground/70">（无文件变更）</div>
  }
  return (
    <div className="divide-y divide-border">
      {changes.map((change, i) => (
        <div key={`${change.path}-${i}`}>
          <div className="flex items-center gap-2 bg-secondary px-3 py-1.5">
            <span className="rounded bg-raised px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {changeLabel[change.kind]}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground/90">{change.path}</span>
            {change.movePath && (
              <span className="truncate font-mono text-[11px] text-muted-foreground">→ {change.movePath}</span>
            )}
            {onOpenFile && change.kind !== 'delete' && (
              <button
                type="button"
                title="打开文件"
                onClick={() =>
                  onOpenFile({ path: resolveDiffFilePath(change.movePath ?? change.path, root), line: null })
                }
                className="rounded p-1 text-muted-foreground hover:bg-card hover:text-foreground"
              >
                <ExternalLink className="size-3" />
              </button>
            )}
          </div>
          <DiffBody text={change.diff} filePath={change.movePath ?? change.path} root={root} onOpenFile={onOpenFile} />
        </div>
      ))}
    </div>
  )
})

export default DiffView

interface DiffSection {
  header: string
  body: string
}

/** Prefer the target path in the diff metadata, using the source for deletions. */
function fileLabel(file: DiffSection): string {
  const metadata = `${file.header}\n${file.body}`.split(/^@@/m, 1)[0]
  const renamed = /^(?:rename to |copy to )(.+)$/m.exec(metadata)?.[1].trim()
  if (renamed) return renamed.replace(/^"|"$/g, '')
  const from = /^--- (.+)$/m.exec(metadata)?.[1].split('\t')[0].trim()
  const to = /^\+\+\+ (.+)$/m.exec(metadata)?.[1].split('\t')[0].trim()
  const path = to && to !== '/dev/null' ? to : from
  if (path && path !== '/dev/null') {
    return path.replace(/^"|"$/g, '').replace(/^[ab]\//, '')
  }
  const header = file.header.replace(/^diff --git /, '')
  return header.replace(/^a\/(.+) b\/\1$/, '$1').replace(/^"a\/(.+)" "b\/\1"$/, '$1')
}

function CollapsibleFileDiff({
  file,
  root,
  reviewed,
  onToggleReviewed,
  onOpenFile,
}: {
  file: DiffSection
  root?: string
  reviewed: boolean
  onToggleReviewed: () => void
  onOpenFile?: (ref: FileRef) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const label = fileLabel(file)
  const name = label.slice(label.lastIndexOf('/') + 1)
  return (
    <details
      className="group min-w-0 overflow-hidden rounded-lg border border-border bg-card"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary
        title={label}
        className="flex min-h-12 min-w-0 cursor-pointer list-none items-center gap-3 bg-secondary/60 px-4 py-2.5 hover:bg-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
      >
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
        />
        <FileDiff aria-hidden="true" className="size-4 shrink-0 text-primary" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={`truncate text-sm font-semibold ${reviewed ? 'line-through text-muted-foreground' : 'text-foreground'}`}
          >
            {name || label}
          </span>
          {name !== label && <span className="truncate font-mono text-xs text-muted-foreground">{label}</span>}
        </span>
        <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
          {onOpenFile && (
            <button
              type="button"
              title="打开源码"
              onClick={() => onOpenFile({ path: resolveDiffFilePath(label, root), line: null })}
              className="rounded p-1 text-muted-foreground hover:bg-card hover:text-foreground"
            >
              <ExternalLink className="size-3.5" />
            </button>
          )}
          <button
            type="button"
            aria-pressed={reviewed}
            onClick={onToggleReviewed}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              reviewed
                ? 'border-success/40 bg-success/15 text-success'
                : 'border-border bg-card text-muted-foreground hover:text-foreground'
            }`}
          >
            <Check className="size-3" />
            {reviewed ? '已审' : '标记已审'}
          </button>
        </div>
      </summary>
      {expanded && (
        <div className="min-w-0 border-t border-border">
          <DiffBody text={file.body} filePath={label} root={root} desktop onOpenFile={onOpenFile} />
        </div>
      )}
    </details>
  )
}

/** Render a whole unified diff, split into per-file sections. */
export const UnifiedDiff = memo(function UnifiedDiff({
  diff,
  root,
  desktop = false,
  collapsible = false,
  onOpenFile,
}: {
  diff: string
  root?: string
  desktop?: boolean
  collapsible?: boolean
  onOpenFile?: (ref: FileRef) => void
}) {
  const [reviewedSet, setReviewedSet] = useState<ReadonlySet<string>>(() => new Set())
  const [collapsedSet, setCollapsedSet] = useState<ReadonlySet<string>>(() => new Set())

  const files = useMemo(() => {
    if (!diff.trim()) return []
    const sections: DiffSection[] = []
    // `diff --git a/x b/x` starts each file section.
    const separator =
      collapsible && !/^diff --git /m.test(diff) ? /^(?=--- [^\r\n]+\r?\n\+\+\+ )/m : /^(?=diff --git )/m
    const parts = diff.split(separator).filter((part) => part.trim())
    for (const part of parts) {
      const newline = part.indexOf('\n')
      sections.push({
        header: newline === -1 ? part : part.slice(0, newline),
        body: collapsible && part.startsWith('--- ') ? part : newline === -1 ? '' : part.slice(newline + 1),
      })
    }
    return sections
  }, [diff, collapsible])

  const toggleReviewed = useCallback((key: string) => {
    setReviewedSet((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const toggleCollapsed = useCallback((key: string) => {
    setCollapsedSet((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  if (!files.length) {
    return <div className="px-3 py-4 text-center text-[12px] text-muted-foreground/70">本次没有文件改动</div>
  }

  const reviewedCount = files.filter((f) => reviewedSet.has(fileLabel(f))).length

  if (collapsible) {
    return (
      <div className="space-y-2 px-3 pb-3">
        {files.length > 1 && (
          <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
            <span>共 {files.length} 个改动文件（点击代码行可划行批注回传 Agent）</span>
            <span>
              已审 {reviewedCount} / {files.length}
            </span>
          </div>
        )}
        {files.map((file) => {
          const label = fileLabel(file)
          return (
            <CollapsibleFileDiff
              key={file.header}
              file={file}
              root={root}
              reviewed={reviewedSet.has(label)}
              onToggleReviewed={() => toggleReviewed(label)}
              onOpenFile={onOpenFile}
            />
          )
        })}
      </div>
    )
  }

  return (
    <div className="divide-y divide-border">
      {files.length > 0 && (
        <div className="flex items-center justify-between bg-secondary/40 px-3 py-1.5 text-[11px] text-muted-foreground">
          <span>点击行号或代码行可添加批注并发送给 Agent（Shift+点击选多行）</span>
          {files.length > 1 && (
            <span className="shrink-0 tabular-nums">
              已审 {reviewedCount} / {files.length}
            </span>
          )}
        </div>
      )}
      {files.map((file, i) => {
        const label = fileLabel(file)
        const reviewed = reviewedSet.has(label)
        const collapsed = collapsedSet.has(label)
        return (
          <div key={`${label}-${i}`}>
            <div
              title={desktop ? label : undefined}
              className={`flex items-center gap-2 px-3 py-1.5 font-mono text-[11px] text-foreground/90 ${
                desktop ? 'sticky top-0 z-1 border-b border-border bg-card font-medium' : 'bg-secondary'
              }`}
            >
              <button
                type="button"
                aria-label={collapsed ? '展开差异' : '折叠差异'}
                onClick={() => toggleCollapsed(label)}
                className="rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <ChevronRight className={`size-3.5 transition-transform ${collapsed ? '' : 'rotate-90'}`} />
              </button>
              <span className={`min-w-0 flex-1 truncate ${reviewed ? 'line-through text-muted-foreground' : ''}`}>
                {label}
              </span>
              {onOpenFile && (
                <button
                  type="button"
                  title="打开文件"
                  onClick={() => onOpenFile({ path: resolveDiffFilePath(label, root), line: null })}
                  className="rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <ExternalLink className="size-3" />
                </button>
              )}
              <button
                type="button"
                aria-pressed={reviewed}
                onClick={() => {
                  const nextReviewed = !reviewed
                  toggleReviewed(label)
                  if (nextReviewed && !collapsed) toggleCollapsed(label)
                }}
                className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 font-sans text-[10px] font-medium transition-colors ${
                  reviewed
                    ? 'border-success/40 bg-success/15 text-success'
                    : 'border-border bg-secondary/50 text-muted-foreground hover:text-foreground'
                }`}
              >
                <Check className="size-2.5" />
                {reviewed ? '已审' : '已审'}
              </button>
            </div>
            {!collapsed && (
              <DiffBody text={file.body} filePath={label} root={root} desktop={desktop} onOpenFile={onOpenFile} />
            )}
          </div>
        )
      })}
    </div>
  )
})
