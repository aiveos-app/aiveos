import { memo } from 'react'
import type { FileChange } from '@aiveos/protocol'
import { ExternalLink } from 'lucide-react'
import type { FileRef } from '../lib/fileLink'
import { DiffBody } from './diff/DiffBody'
import { changeLabel, parseDiffLines, resolveDiffFilePath } from './diff/diffParser'
import { UnifiedDiff } from './diff/UnifiedDiff'

export { parseDiffLines, UnifiedDiff }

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
        <div key={`${change.path}-${i}`} className="[content-visibility:auto] [contain-intrinsic-size:auto_240px]">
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
