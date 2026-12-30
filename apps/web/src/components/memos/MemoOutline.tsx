import { useState } from 'react'
import { ChevronDown, ChevronRight, GitBranch, Table2, X } from 'lucide-react'
import type { HeadingOutlineItem } from './MemoFloatingMenus'

export function MemoOutline({
  items,
  jump,
  close,
}: {
  items: HeadingOutlineItem[]
  jump: (item: HeadingOutlineItem) => void
  close: () => void
}) {
  const [collapsed, setCollapsed] = useState(new Set<number>())
  const [selected, setSelected] = useState(0)
  let hiddenBelow = 0
  const headings = items.filter((i) => !i.block)
  const blocks = items.filter((i) => i.block)
  function entry(item: HeadingOutlineItem, index: number) {
    if (!item.block && hiddenBelow && item.level > hiddenBelow) return null
    const expandable = !item.block && headings[index + 1]?.level > item.level
    const folded = expandable && collapsed.has(item.line)
    hiddenBelow = folded ? item.level : 0
    const Icon = folded ? ChevronRight : ChevronDown
    return (
      <div
        key={item.line}
        className="flex items-center rounded-md text-muted-foreground hover:bg-secondary"
        style={{ paddingLeft: item.block ? 0 : Math.max(0, item.level - 1) * 10 }}
      >
        {expandable ? (
          <button
            type="button"
            className="shrink-0 p-1.5"
            aria-expanded={!folded}
            aria-label={`${folded ? '展开' : '折叠'} ${item.text}`}
            onClick={() =>
              setCollapsed((prev) => {
                const next = new Set(prev)
                if (folded) next.delete(item.line)
                else next.add(item.line)
                return next
              })
            }
          >
            <Icon size={14} />
          </button>
        ) : null}
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left aria-current:text-foreground"
          title={item.text}
          aria-current={selected === item.line ? 'location' : undefined}
          onClick={(event) => {
            const narrow = (event.currentTarget.closest('.memo-editor')?.clientWidth ?? 0) < 850
            setSelected(item.line)
            if (narrow) close()
            jump(item)
          }}
        >
          {item.block === 'table' ? (
            <Table2 className="shrink-0" size={14} />
          ) : item.block ? (
            <GitBranch className="shrink-0" size={14} />
          ) : null}
          <span className="truncate">{item.text}</span>
        </button>
      </div>
    )
  }
  return (
    <>
      <button type="button" className="memo-outline-mask" onClick={close} aria-label="收起大纲" />
      <nav
        aria-label="备忘录大纲"
        className="memo-outline scroll-y w-56 shrink-0 border-r border-border bg-card px-2 pb-4 text-xs"
      >
        <div className="sticky top-0 flex items-center justify-between bg-card px-2 py-2 font-medium">
          文档大纲
          <button type="button" aria-label="关闭大纲" className="rounded-md p-1.5 hover:bg-secondary" onClick={close}>
            <X size={14} />
          </button>
        </div>
        {headings.map(entry)}
        {blocks.length > 0 && (
          <div className="mt-3 border-t border-border pt-3">
            <div className="mb-1 px-2 text-muted-foreground">表格与图表</div>
            {blocks.map(entry)}
          </div>
        )}
      </nav>
    </>
  )
}
