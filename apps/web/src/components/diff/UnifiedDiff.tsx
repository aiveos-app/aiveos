import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, ExternalLink, FileDiff } from 'lucide-react'
import { useRunnerApi } from '../../lib/api'
import { useGitRefresh, type GitSelection } from '../../lib/gitReview'
import type { FileRef } from '../../lib/fileLink'
import { DiffBody } from './DiffBody'
import { type DiffSection, fileLabel, resolveDiffFilePath } from './diffParser'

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
      className="group min-w-0 overflow-hidden rounded-lg border border-border bg-card [content-visibility:auto] [contain-intrinsic-size:auto_52px]"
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
  git,
  root,
  desktop = false,
  collapsible = false,
  onSwitchFile,
  onOpenFile,
}: {
  diff: string
  git?: GitSelection
  root?: string
  desktop?: boolean
  collapsible?: boolean
  onSwitchFile?: (path: string, git: GitSelection) => void
  onOpenFile?: (ref: FileRef) => void
}) {
  const api = useRunnerApi()
  const [paths, setPaths] = useState<Awaited<ReturnType<typeof api.gitStatus>>['files']>([])
  const [update, refresh] = useState(0)
  const refreshPaths = useCallback(() => refresh((n) => n + 1), [])
  const single = onSwitchFile && git?.relative ? git.repo : undefined
  useGitRefresh(single, refreshPaths)
  useEffect(() => {
    if (!single) return
    let active = true
    setPaths([])
    void api.gitStatus(single).then(
      (result) => {
        if (active) setPaths(result.files)
      },
      () => {},
    )
    return () => {
      active = false
    }
  }, [api, single, update])
  const candidates = paths.filter((file) => (git?.range === 'staged' ? file.staged : file.unstaged || file.untracked))
  const current = candidates.findIndex((file) => file.path === git?.relative)
  const [changesOnly, setChangesOnly] = useState(false)
  const sectionsRef = useRef<HTMLDivElement>(null)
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

  useEffect(() => {
    const available = new Set(files.map((file) => file.header + file.body))
    const prune = (prev: ReadonlySet<string>) => {
      const next = new Set([...prev].filter((key) => available.has(key)))
      return next.size === prev.size ? prev : next
    }
    setReviewedSet(prune)
    setCollapsedSet(prune)
  }, [files])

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

  const reviewedCount = files.filter((f) => reviewedSet.has(f.header + f.body)).length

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
        {files.map((file) => (
          <CollapsibleFileDiff
            key={file.header}
            file={file}
            root={root}
            reviewed={reviewedSet.has(file.header + file.body)}
            onToggleReviewed={() => toggleReviewed(file.header + file.body)}
            onOpenFile={onOpenFile}
          />
        ))}
      </div>
    )
  }

  return (
    <div className="divide-y divide-border" ref={sectionsRef}>
      {git ? (
        <div className="flex items-center justify-between gap-1 bg-secondary/40 px-2 text-xs text-muted-foreground">
          <button
            type="button"
            className="min-h-11 shrink-0 px-1 text-foreground md:min-h-8"
            aria-pressed={changesOnly}
            onClick={() => setChangesOnly(!changesOnly)}
          >
            {changesOnly ? '显示上下文' : '仅看修改'}
          </button>
          <span>
            {files.length > 1
              ? '已审 ' + reviewedCount + ' / ' + files.length
              : desktop
                ? '点击行号批注 · Shift 多选'
                : '轻点代码行批注'}
          </span>
        </div>
      ) : (
        files.length > 0 && (
          <div className="flex items-center justify-between bg-secondary/40 px-3 py-1.5 text-[11px] text-muted-foreground">
            <span>
              {desktop
                ? '点击行号或代码行可添加批注并发送给 Agent（Shift+点击选多行）'
                : '轻点代码行批注，选择多行可指定结束行'}
            </span>
            {files.length > 1 && (
              <span className="shrink-0 tabular-nums">
                已审 {reviewedCount} / {files.length}
              </span>
            )}
          </div>
        )
      )}
      {files.map((file, i) => {
        const label = fileLabel(file)
        const reviewed = reviewedSet.has(file.header + file.body)
        const collapsed = collapsedSet.has(file.header + file.body)
        return (
          <div key={`${label}-${i}`} className="[content-visibility:auto] [contain-intrinsic-size:auto_240px]">
            <div
              tabIndex={-1}
              title={label}
              className={`flex items-center gap-2 px-3 py-1.5 font-mono focus:ring-1 focus:ring-inset focus:ring-primary text-[11px] text-foreground/90 ${
                desktop
                  ? 'sticky top-0 z-1 border-b border-border bg-card font-medium'
                  : git
                    ? 'sticky top-0 z-1 bg-secondary py-0! px-1! gap-0!'
                    : 'bg-secondary'
              }`}
            >
              <button
                type="button"
                aria-label={collapsed ? '展开差异' : '折叠差异'}
                onClick={() => toggleCollapsed(file.header + file.body)}
                className="grid size-11 shrink-0 place-items-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground md:size-6"
              >
                <ChevronRight className={`size-3.5 transition-transform ${collapsed ? '' : 'rotate-90'}`} />
              </button>
              <span className={`min-w-0 flex-1 truncate ${reviewed ? 'line-through text-muted-foreground' : ''}`}>
                {!desktop && label.includes('/') ? (
                  <>
                    <span className="block truncate font-semibold">{label.slice(label.lastIndexOf('/') + 1)}</span>
                    <span className="block truncate text-[10px] text-muted-foreground">
                      {label.slice(0, label.lastIndexOf('/') + 1)}
                    </span>
                  </>
                ) : (
                  label
                )}
              </span>
              {git &&
                (files.length > 1 || (git.relative && onSwitchFile && current >= 0 && candidates.length > 1)) &&
                ([-1, 1] as const).map((direction) => (
                  <button
                    key={direction}
                    type="button"
                    aria-label={direction === -1 ? '上一个文件' : '下一个文件'}
                    className="grid size-11 shrink-0 place-items-center rounded hover:bg-background disabled:opacity-30 md:size-7"
                    disabled={files.length > 1 ? !files[i + direction] : !candidates[current + direction]}
                    onClick={() => {
                      if (files.length > 1) {
                        const next = sectionsRef.current?.children[i + direction + 1]
                        next?.scrollIntoView({ block: 'start' })
                        if (next?.firstElementChild instanceof HTMLElement)
                          next.firstElementChild.focus({ preventScroll: true })
                      } else {
                        const adjacent = candidates[current + direction]
                        if (adjacent)
                          onSwitchFile?.(adjacent.fullPath, {
                            ...git,
                            relative: adjacent.path,
                            untracked: adjacent.untracked,
                            renamedFrom: adjacent.index === 'R' ? adjacent.origPath : undefined,
                            deleted: (git.range === 'staged' ? adjacent.index : adjacent.working) === 'D',
                          })
                      }
                    }}
                  >
                    {direction === -1 ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
                  </button>
                ))}
              {onOpenFile && !git?.deleted && (
                <button
                  type="button"
                  title="打开文件"
                  onClick={() => onOpenFile({ path: resolveDiffFilePath(label, root), line: null })}
                  className="grid size-11 shrink-0 place-items-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground md:size-6"
                >
                  <ExternalLink className="size-3" />
                </button>
              )}
              <button
                type="button"
                aria-pressed={reviewed}
                onClick={() => {
                  const nextReviewed = !reviewed
                  toggleReviewed(file.header + file.body)
                  if (nextReviewed && !collapsed) toggleCollapsed(file.header + file.body)
                }}
                className={`inline-flex min-h-11 md:min-h-5 shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 font-sans text-[10px] font-medium transition-colors ${
                  reviewed
                    ? 'border-success/40 bg-success/15 text-success'
                    : 'border-border bg-secondary/50 text-muted-foreground hover:text-foreground'
                }`}
              >
                <Check className="size-2.5" />
                {reviewed ? '已审' : '标记已审'}
              </button>
            </div>
            {!collapsed && (
              <DiffBody
                key={label}
                changesOnly={changesOnly}
                git={git}
                text={file.body}
                filePath={label}
                root={root}
                desktop={desktop}
                onOpenFile={onOpenFile}
              />
            )}
          </div>
        )
      })}
    </div>
  )
})
