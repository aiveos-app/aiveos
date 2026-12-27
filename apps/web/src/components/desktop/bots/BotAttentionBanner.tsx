import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react'
import type { BotAttentionItem } from '@aiveos/protocol'
import { KIND_BADGE } from './botSidebarUtils'

export function BotAttentionBanner({
  items,
  open,
  onToggle,
  onSelectItem,
}: {
  items: BotAttentionItem[]
  open: boolean
  onToggle: () => void
  onSelectItem: (item: BotAttentionItem) => void
}) {
  if (items.length === 0) return null

  return (
    <div className="border-b border-border/70 px-2.5 py-2">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1.5 text-left text-[11px] font-medium text-warning transition-colors hover:bg-warning/15"
      >
        <span className="flex items-center gap-1.5">
          <AlertTriangle className="size-3.5 shrink-0" />
          {items.length} 项待处理
        </span>
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
      </button>
      {open && (
        <div className="mt-1.5 max-h-48 space-y-1 overflow-y-auto">
          {items.map((item) => {
            const badge = KIND_BADGE[item.kind]
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectItem(item)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-secondary/60"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11px] font-medium text-foreground">{item.title}</div>
                  <div className="truncate text-[10px] text-muted-foreground">
                    {item.runnerName || item.runnerId} · {item.reason}
                  </div>
                </div>
                <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] ${badge.cls}`}>{badge.label}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
