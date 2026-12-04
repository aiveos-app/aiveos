import { memo, useMemo, useState } from 'react'
import type { FileChange } from '@aiveos/protocol'
import { ChevronRight, FileDiff } from 'lucide-react'

interface DiffLine {
  kind: 'add' | 'del' | 'hunk' | 'meta' | 'context'
  text: string
}

/**
 * Line-level classification. We colour by prefix rather than running a real
 * parser — it is what every mobile diff viewer does, and it stays O(n) on a
 * phone.
 */
function classify(line: string): DiffLine['kind'] {
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+++') || line.startsWith('---')) return 'meta'
  if (line.startsWith('diff ') || line.startsWith('index ')) return 'meta'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'context'
}

const lineClass: Record<DiffLine['kind'], string> = {
  add: 'bg-success/15 text-success border-l-2 border-success',
  del: 'bg-destructive/15 text-destructive border-l-2 border-destructive',
  hunk: 'bg-primary/15 text-primary border-l-2 border-primary/60 font-semibold',
  meta: 'text-muted-foreground bg-secondary',
  context: 'text-muted-foreground',
}

function DiffBody({ text, desktop = false }: { text: string; desktop?: boolean }) {
  const lines = useMemo<DiffLine[]>(
    () => text.split(/\r?\n/).map((raw) => ({ kind: classify(raw), text: raw })),
    [text],
  )

  if (!text.trim()) {
    return <div className="px-3 py-2 text-[12px] text-muted-foreground/70">（无差异内容）</div>
  }

  return (
    <pre
      className={
        desktop ? 'scroll-x font-mono text-xs leading-[1.7]' : 'scroll-x max-h-96 font-mono text-[11px] leading-[1.5]'
      }
    >
      {lines.map((line, i) => (
        <div key={i} className={`px-3 whitespace-pre ${lineClass[line.kind]}`}>
          {line.text || ' '}
        </div>
      ))}
    </pre>
  )
}

const changeLabel: Record<FileChange['kind'], string> = {
  add: '新增',
  delete: '删除',
  update: '修改',
}

const DiffView = memo(function DiffView({ changes }: { changes: FileChange[] }) {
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
            <span className="truncate font-mono text-[11px] text-foreground/90">{change.path}</span>
            {change.movePath && (
              <span className="truncate font-mono text-[11px] text-muted-foreground">→ {change.movePath}</span>
            )}
          </div>
          <DiffBody text={change.diff} />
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

function CollapsibleFileDiff({ file }: { file: DiffSection }) {
  const [expanded, setExpanded] = useState(false)
  const label = fileLabel(file)
  const name = label.slice(label.lastIndexOf('/') + 1)
  return (
    <details
      className="group min-w-0 overflow-hidden rounded-lg border border-border bg-card"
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
          <span className="truncate text-sm font-semibold text-foreground">{name || label}</span>
          {name !== label && <span className="truncate font-mono text-xs text-muted-foreground">{label}</span>}
        </span>
      </summary>
      {expanded && (
        <div className="min-w-0 border-t border-border">
          <DiffBody text={file.body} desktop />
        </div>
      )}
    </details>
  )
}

/** Render a whole unified diff, split into per-file sections. */
export const UnifiedDiff = memo(function UnifiedDiff({
  diff,
  desktop = false,
  collapsible = false,
}: {
  diff: string
  desktop?: boolean
  collapsible?: boolean
}) {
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

  if (!files.length) {
    return <div className="px-3 py-4 text-center text-[12px] text-muted-foreground/70">本次没有文件改动</div>
  }

  if (collapsible) {
    return (
      <div className="space-y-2 px-3 pb-3">
        {files.map((file) => (
          <CollapsibleFileDiff key={file.header} file={file} />
        ))}
      </div>
    )
  }

  return (
    <div className="divide-y divide-border">
      {files.map((file, i) => {
        const header = file.header.replace(/^diff --git /, '')
        const label = desktop ? header.replace(/^a\/(.+) b\/\1$/, '$1') : header
        return (
          <div key={i}>
            <div
              title={desktop ? label : undefined}
              className={`truncate px-3 py-1.5 font-mono text-[11px] text-foreground/90 ${desktop ? 'sticky top-0 z-1 border-b border-border bg-card font-medium' : 'bg-secondary'}`}
            >
              {label}
            </div>
            <DiffBody text={file.body} desktop={desktop} />
          </div>
        )
      })}
    </div>
  )
})
