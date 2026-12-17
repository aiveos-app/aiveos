import { useEffect, useId, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { Search } from 'lucide-react'

export interface CommandItem {
  id: string
  label: string
  hint?: string
  shortcut?: string
  icon: React.ReactNode
  run: () => void
}

export default function CommandPaletteDialog({
  open,
  setOpen,
  query,
  onQueryChange,
  items,
  loading,
  resultError,
  container,
}: {
  open: boolean
  setOpen: (open: boolean) => void
  query: string
  onQueryChange: (query: string) => void
  items: CommandItem[]
  loading: boolean | ''
  resultError?: boolean | ''
  container?: HTMLElement | null
}) {
  const [selectedIndex, setSelectedIndex] = useState(0)
  const resultsId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const pendingCommand = useRef<(() => void) | null>(null)
  const highlighted = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) setSelectedIndex(0)
  }, [open])

  useEffect(() => {
    setSelectedIndex((prev) => (items.length === 0 ? 0 : Math.min(prev, items.length - 1)))
  }, [items.length])

  const execute = (item: CommandItem) => {
    pendingCommand.current = item.run
    setOpen(false)
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            inputRef.current?.focus()
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            previousFocus.current?.focus()
            const command = pendingCommand.current
            pendingCommand.current = null
            command?.()
          }}
          onKeyDown={(e) => {
            if (e.target !== inputRef.current || e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSelectedIndex((i) => (items.length ? (i + 1) % items.length : 0))
              requestAnimationFrame(() => highlighted.current?.scrollIntoView({ block: 'nearest' }))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSelectedIndex((i) => (items.length ? (i - 1 + items.length) % items.length : 0))
              requestAnimationFrame(() => highlighted.current?.scrollIntoView({ block: 'nearest' }))
            } else if (e.key === 'Enter' && items[selectedIndex]) {
              e.preventDefault()
              execute(items[selectedIndex])
            }
          }}
          className="fixed top-[min(14vh,100px)] left-1/2 z-50 flex max-h-[76vh] w-[calc(100%-2rem)] max-w-[560px] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl"
        >
          <Dialog.Title className="sr-only">命令面板</Dialog.Title>
          <div className="flex shrink-0 items-center gap-2.5 border-b border-border px-4 py-3.5">
            <Search className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                onQueryChange(e.target.value)
                setSelectedIndex(0)
              }}
              aria-label="搜索会话或命令"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={true}
              aria-controls={resultsId}
              aria-activedescendant={items[selectedIndex] ? `${resultsId}-${selectedIndex}` : undefined}
              placeholder="搜索 Agent 会话或输入命令…"
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
            />
            <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              ESC
            </kbd>
          </div>

          <div
            id={resultsId}
            role="listbox"
            aria-label="搜索结果"
            aria-busy={Boolean(loading)}
            className="scroll-y min-h-0 flex-1 p-1.5"
          >
            {items.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-muted-foreground">
                {loading ? '正在搜索…' : resultError ? '暂时无法搜索会话，请修改关键词重试。' : '没有匹配的结果'}
              </div>
            ) : (
              items.map((item, idx) => (
                <div key={item.id} role="presentation">
                  <button
                    type="button"
                    id={`${resultsId}-${idx}`}
                    role="option"
                    aria-selected={idx === selectedIndex}
                    tabIndex={-1}
                    ref={idx === selectedIndex ? highlighted : undefined}
                    onMouseMove={() => setSelectedIndex(idx)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => execute(item)}
                    className={`relative flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                      idx === selectedIndex
                        ? 'bg-secondary text-foreground'
                        : 'text-foreground/85 hover:bg-secondary/50'
                    }`}
                  >
                    {item.icon}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.hint && (
                      <span className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        {item.hint}
                      </span>
                    )}
                    {item.shortcut && (
                      <kbd className="font-mono text-[10px] text-muted-foreground">{item.shortcut}</kbd>
                    )}
                  </button>
                </div>
              ))
            )}
          </div>
          <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
            <span role="status">
              {loading ? '正在读取会话…' : resultError ? '会话列表暂时不可用' : `${items.length} 项结果`}
            </span>
            <span aria-hidden="true" className="flex items-center gap-2">
              <kbd className="workbench-key">↑ ↓</kbd> 选择
              <kbd className="workbench-key">↵</kbd> 打开
            </span>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
