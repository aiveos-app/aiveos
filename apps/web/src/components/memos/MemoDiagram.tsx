import { useState, useRef } from 'react'
import { type BlockEditor, useBlockEscape } from './blockEditor'
import { Dialog } from 'radix-ui'
import { ChevronDown, ChevronUp, Copy, Maximize2, Minus, Plus, X } from 'lucide-react'
import { copyText } from '../../lib/clipboard'
import Mermaid from '../Mermaid'

export function MemoDiagram({ editor, source }: { editor: BlockEditor; source: string }) {
  const [editing, setEditing] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  useBlockEscape(editing, field, () => setEditing(false))
  const [zoom, setZoom] = useState(1)
  const [copied, setCopied] = useState(false)
  const first = source.indexOf('\n')
  const last = source.lastIndexOf('\n')
  const code = source.slice(first + 1, last)
  const write = (text: string) => {
    const open = source.slice(0, first)
    const close = source.slice(last + 1)
    const marker = open[0]
    let length = 0
    for (const line of text.split('\n')) {
      const run = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1]
      if (run?.startsWith(marker)) length = Math.max(length, run.length + 1)
    }
    const fence = (line: string) =>
      line.replace(
        /^(\s*)(`+|~+)/,
        (_, prefix: string, marks: string) => prefix + marker.repeat(Math.max(length, marks.length)),
      )
    editor.replace([fence(open), text, fence(close)].join('\n'), true)
  }
  return (
    <div className="memo-diagram overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex flex-wrap items-center gap-1 bg-secondary px-2 py-1 text-xs text-muted-foreground [&_button]:rounded [&_button]:p-1.5 [&_button:hover]:bg-raised">
        <button type="button" title="编辑代码块语言" onClick={editor.source} className="mr-auto font-mono">
          mermaid
        </button>
        <button type="button" onClick={() => setEditing(!editing)}>
          {editing ? '收起代码' : '查看代码'}
        </button>
        <button
          type="button"
          title="复制 Mermaid 代码"
          aria-label="复制 Mermaid 代码"
          onClick={async (e) => {
            setCopied(await copyText(code, e.currentTarget))
          }}
        >
          {copied ? '已复制' : <Copy size={15} />}
        </button>
        <button
          type="button"
          aria-label={expanded ? '收起图表' : '展开完整图'}
          title={expanded ? '收起图表' : '展开完整图'}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
        <Dialog.Root
          open={enlarged}
          onOpenChange={(open) => {
            setZoom(1)
            setEnlarged(open)
          }}
        >
          <Dialog.Trigger asChild>
            <button type="button" title="放大图表" aria-label="放大图表">
              <Maximize2 size={15} />
            </button>
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/65" />
            <Dialog.Content
              aria-describedby={undefined}
              className="fixed inset-3 z-[71] flex flex-col overflow-hidden rounded-xl border border-border bg-card text-foreground"
            >
              <div className="flex items-center gap-3 border-b border-border px-4 py-2 text-sm [&_button]:p-2">
                <Dialog.Title className="mr-auto font-mono">Mermaid</Dialog.Title>
                <button type="button" aria-label="缩小" onClick={() => setZoom(Math.max(0.25, zoom - 0.25))}>
                  <Minus size={16} />
                </button>
                <button type="button" aria-label="还原缩放" onClick={() => setZoom(1)}>
                  {zoom * 100}%
                </button>
                <button type="button" aria-label="放大" onClick={() => setZoom(Math.min(4, zoom + 0.25))}>
                  <Plus size={16} />
                </button>
                <Dialog.Close aria-label="关闭图表">
                  <X size={16} />
                </Dialog.Close>
              </div>
              <div
                className="min-h-0 flex-1 cursor-grab overflow-auto active:cursor-grabbing"
                onPointerDown={(e) => {
                  if (e.pointerType === 'mouse') {
                    e.preventDefault()
                    e.currentTarget.setPointerCapture(e.pointerId)
                  }
                }}
                onPointerMove={(e) => {
                  const el = e.currentTarget
                  if (el.hasPointerCapture(e.pointerId) && e.pointerType === 'mouse')
                    el.scrollBy(-e.movementX, -e.movementY)
                }}
              >
                <div style={{ zoom }} className="min-w-max">
                  <Mermaid code={code} />
                </div>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
      {editing && (
        <textarea
          ref={field}
          aria-label="Mermaid 源码"
          value={code}
          spellCheck={false}
          rows={Math.min(10, Math.max(3, code.split('\n').length + 1))}
          className="block w-full resize-y border-b border-border bg-background p-3 font-mono text-xs leading-relaxed outline-none"
          onChange={(e) => {
            setCopied(false)
            write(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if ((e.metaKey || e.ctrlKey) && /^[zy]$/i.test(e.key)) {
              e.preventDefault()
              editor.history(e.shiftKey || e.key.toLowerCase() === 'y')
            }
          }}
        />
      )}
      <div
        className={expanded ? 'cursor-zoom-in' : 'max-h-80 overflow-auto cursor-zoom-in'}
        onClickCapture={(e) => {
          if (e.target instanceof Element && e.target.closest('svg')) setEnlarged(true)
        }}
      >
        <Mermaid code={code} keepLastValid />
      </div>
    </div>
  )
}
