import { Check, MessageSquarePlus, Send, Trash2, X } from 'lucide-react'
import type { ArtifactAnnotation, ArtifactBlock } from '../../lib/artifacts'
import type { FileRef } from '../../lib/fileLink'
import Markdown from '../Markdown'
import { Button } from '../ui/button'

export interface SelectionDraft {
  blockIndex: number
  heading?: string
  quote: string
  top?: number
  left?: number
}

export function ArtifactBlockList({
  blocks,
  annotations,
  activeDraft,
  commentText,
  cwd,
  desktop,
  onOpenFile,
  onStartAnnotate,
  onCancelDraft,
  onCommentChange,
  onSaveDraft,
  onRemoveAnnotation,
}: {
  blocks: ArtifactBlock[]
  annotations: ArtifactAnnotation[]
  activeDraft: SelectionDraft | null
  commentText: string
  cwd?: string
  desktop: boolean
  onOpenFile?: (ref: FileRef) => void
  onStartAnnotate: (block: ArtifactBlock, quote?: string) => void
  onCancelDraft: () => void
  onCommentChange: (value: string) => void
  onSaveDraft: (sendImmediately: boolean) => void
  onRemoveAnnotation: (id: string) => void
}) {
  const annotationsByBlock = new Map<number, ArtifactAnnotation[]>()
  for (const ann of annotations) {
    const list = annotationsByBlock.get(ann.blockIndex) ?? []
    list.push(ann)
    annotationsByBlock.set(ann.blockIndex, list)
  }

  return (
    <div className="mx-auto max-w-3xl space-y-2.5">
      {blocks.map((block) => {
        const blockAnns = annotationsByBlock.get(block.index) ?? []
        const draftingHere = activeDraft?.blockIndex === block.index
        return (
          <div
            key={block.index}
            data-artifact-block={block.index}
            className={`group/block relative rounded-lg border px-3 py-2 transition-colors ${
              draftingHere || blockAnns.length > 0
                ? 'border-primary/45 bg-primary/5'
                : 'border-transparent hover:border-border/80 hover:bg-card/50'
            }`}
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 text-sm leading-relaxed text-foreground">
                <Markdown text={block.markdown} cwd={cwd} onOpenFile={onOpenFile} />
              </div>
              <button
                type="button"
                aria-label={`批注第 ${block.index + 1} 段`}
                title="批注此段"
                onClick={() => onStartAnnotate(block)}
                className={`mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground transition-opacity hover:border-primary/40 hover:text-primary ${
                  desktop ? 'opacity-0 group-hover/block:opacity-100 focus-visible:opacity-100' : 'opacity-100'
                }`}
              >
                <MessageSquarePlus className="size-3" />
                批注
              </button>
            </div>

            {blockAnns.length > 0 && (
              <div className="mt-2 space-y-1.5 border-t border-border/60 pt-2">
                {blockAnns.map((ann) => (
                  <div
                    key={ann.id}
                    className="flex items-start gap-2 rounded-md border border-primary/25 bg-card/85 px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      {ann.quote && <div className="truncate text-[11px] text-muted-foreground">“{ann.quote}”</div>}
                      <div className="mt-0.5 whitespace-pre-wrap text-foreground">{ann.comment}</div>
                    </div>
                    <button
                      type="button"
                      aria-label="删除此条批注"
                      onClick={() => onRemoveAnnotation(ann.id)}
                      className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {draftingHere && activeDraft && (
              <div className="mt-2 rounded-lg border border-primary/40 bg-card p-2.5 shadow-xs">
                <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="truncate">
                    引用：{activeDraft.heading ? `【${activeDraft.heading}】 ` : ''}“{activeDraft.quote}”
                  </span>
                  <button
                    type="button"
                    aria-label="取消批注"
                    onClick={onCancelDraft}
                    className="rounded p-0.5 hover:bg-secondary"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
                <textarea
                  aria-label="输入批注意见"
                  rows={2}
                  value={commentText}
                  onChange={(event) => onCommentChange(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && commentText.trim()) {
                      event.preventDefault()
                      onSaveDraft(false)
                    }
                  }}
                  placeholder="写下你的修改意见或补充要求…"
                  className="w-full resize-none rounded-md border border-input bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus:border-primary"
                />
                <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!commentText.trim()}
                    onClick={() => onSaveDraft(false)}
                  >
                    <Check className="size-3.5" />
                    加入批注清单
                  </Button>
                  <Button type="button" size="sm" disabled={!commentText.trim()} onClick={() => onSaveDraft(true)}>
                    <Send className="size-3.5" />
                    立即发送修订
                  </Button>
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
