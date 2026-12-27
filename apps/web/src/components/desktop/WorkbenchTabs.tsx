import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import type { WorkbenchTab } from '../../lib/workbench'
import { shortPath } from '../../lib/format'
import { WORKBENCH_TAB_MENU_ITEM_CLASS, WorkbenchTabItem } from './WorkbenchTabItem'

export default function WorkbenchTabs({
  tabs,
  paneIndex,
  scrollOffsets,
  label = '打开的标签页',
  activeTabId,
  secondaryTabId,
  onSelect,
  onClose,
  onCloseTabs,
  onRevealSession,
  onRevealFile,
  onCloseAll,
  onClosePane,
  onSplit,
  compact = false,
  contextPath,
  contextRunner,
  defaultScope = '',
  runnerName,
  menuContainer,
}: {
  tabs: WorkbenchTab[]
  paneIndex: number
  scrollOffsets: RefObject<number[]>
  label?: string
  activeTabId: string | null
  secondaryTabId: string | null
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onCloseTabs: (ids: string[]) => void
  onRevealSession: (threadId: string, runnerId?: string) => void
  onRevealFile?: (path: string, runnerId?: string) => void
  onCloseAll: (id: string) => void
  onClosePane?: () => void
  onSplit?: (id: string) => void
  compact?: boolean
  contextPath?: string
  contextRunner?: string
  defaultScope?: string
  runnerName?: (id?: string) => string | undefined
  menuContainer: HTMLElement | null
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ overflow: false, viewportWidth: 0, start: true, end: true })

  const measure = useCallback(() => {
    const container = containerRef.current
    const scroll = scrollRef.current
    const content = tabsRef.current
    if (!container || !scroll || !content) return
    const viewportWidth = scroll.clientWidth
    const next = {
      overflow: content.offsetWidth > container.clientWidth,
      viewportWidth,
      start: scroll.scrollLeft <= 1,
      end: scroll.scrollLeft + viewportWidth >= scroll.scrollWidth - 1,
    }
    setEdges((previous) =>
      previous.overflow === next.overflow &&
      previous.viewportWidth === next.viewportWidth &&
      previous.start === next.start &&
      previous.end === next.end
        ? previous
        : next,
    )
  }, [])

  const syncScroll = useCallback(() => {
    const scroll = scrollRef.current
    if (scroll?.clientWidth) scrollOffsets.current[paneIndex] = scroll.scrollLeft
    measure()
  }, [measure, paneIndex, scrollOffsets])

  const revealActiveTab = useCallback(() => {
    const scroll = scrollRef.current
    const active = activeRef.current
    if (!scroll || !active) return
    const viewport = scroll.getBoundingClientRect()
    const tab = active.getBoundingClientRect()
    if (tab.left < viewport.left || tab.width > viewport.width) {
      scroll.scrollLeft += tab.left - viewport.left
    } else if (tab.right > viewport.right) {
      scroll.scrollLeft += tab.right - viewport.right
    }
  }, [])

  useLayoutEffect(() => {
    const observer = new ResizeObserver(measure)
    for (const element of [containerRef.current, scrollRef.current, tabsRef.current]) {
      if (element) observer.observe(element)
    }
    measure()
    return () => observer.disconnect()
  }, [measure])

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    if (!scroll?.clientWidth || !edges.viewportWidth) return
    // The overflow arrows can change the viewport width after the first measurement.
    if (scroll.clientWidth !== edges.viewportWidth) {
      measure()
      return
    }
    scroll.scrollLeft = scrollOffsets.current[paneIndex] ?? 0
    if (activeTabId) revealActiveTab()
    syncScroll()
  }, [activeTabId, edges.viewportWidth, measure, paneIndex, revealActiveTab, scrollOffsets, syncScroll])

  useEffect(() => {
    const container = containerRef.current
    if (!container || compact) return
    const onWheel = (event: WheelEvent) => {
      const scroll = scrollRef.current
      if (!scroll || event.ctrlKey || scroll.scrollWidth <= scroll.clientWidth) return
      const raw = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
      if (raw === 0) return
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientWidth : 1
      event.preventDefault()
      scroll.scrollLeft += raw * scale
      syncScroll()
    }
    container.addEventListener('wheel', onWheel, { passive: false })
    return () => container.removeEventListener('wheel', onWheel)
  }, [compact, syncScroll])

  function scrollTabs(direction: -1 | 1) {
    const scroll = scrollRef.current
    if (!scroll) return
    scroll.scrollBy({ left: scroll.clientWidth * 0.75 * direction })
    syncScroll()
  }

  const focusSelectedTab = useCallback(() => {
    requestAnimationFrame(() => {
      const tab = activeRef.current?.isConnected
        ? activeRef.current
        : document.querySelector<HTMLElement>('.workbench-pane[data-focused="true"] [role="tab"][aria-selected="true"]')
      tab?.focus({ preventScroll: true })
    })
  }, [])

  const arrowClass =
    'grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-30'
  const pathLabel =
    contextPath &&
    (/[\\/]bot-workspaces[\\/]/.test(contextPath)
      ? 'Bot'
      : contextRunner
        ? contextPath.split(/[\\/]/).filter(Boolean).at(-1) || contextPath
        : shortPath(contextPath, 2))

  return (
    <div ref={containerRef} className="workbench-tabs flex h-full min-w-0 flex-1 items-center">
      {!compact && edges.overflow && (
        <button
          type="button"
          aria-label="向左滚动标签"
          title="向左滚动标签"
          disabled={edges.start}
          onClick={() => scrollTabs(-1)}
          className={arrowClass}
        >
          <ChevronLeft aria-hidden="true" className="size-3.5" />
        </button>
      )}
      <div
        ref={scrollRef}
        onScroll={syncScroll}
        className="flex h-full min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div
          ref={tabsRef}
          role="tablist"
          aria-label={label}
          className={`flex h-full shrink-0 items-center gap-1 px-1 ${compact ? 'w-full' : 'w-max'}`}
        >
          {tabs.map((tab, index) => (
            <WorkbenchTabItem
              key={tab.id}
              tab={tab}
              index={index}
              tabs={tabs}
              isActive={tab.id === activeTabId}
              isSecondary={tab.id === secondaryTabId}
              compact={compact}
              defaultScope={defaultScope}
              contextPath={contextPath}
              contextRunner={contextRunner}
              pathLabel={pathLabel}
              runnerName={runnerName}
              activeRef={activeRef}
              menuContainer={menuContainer}
              onSelect={onSelect}
              onClose={onClose}
              onCloseTabs={onCloseTabs}
              onRevealSession={onRevealSession}
              onRevealFile={onRevealFile}
              onCloseAll={onCloseAll}
              onClosePane={onClosePane}
              onSplit={onSplit}
              onRevealActiveTab={revealActiveTab}
              onSyncScroll={syncScroll}
              onFocusSelectedTab={focusSelectedTab}
            />
          ))}
        </div>
        {!compact && onClosePane && (
          <ContextMenu.Root>
            <ContextMenu.Trigger asChild>
              <div className="h-full min-w-0 flex-1" />
            </ContextMenu.Trigger>
            <ContextMenu.Portal container={menuContainer}>
              <ContextMenu.Content
                aria-label="分屏操作"
                collisionPadding={8}
                className="z-50 min-w-36 rounded-lg border border-border bg-popover p-1 text-foreground shadow-xl"
              >
                <ContextMenu.Item className={WORKBENCH_TAB_MENU_ITEM_CLASS} onSelect={onClosePane}>
                  收起此分屏
                </ContextMenu.Item>
              </ContextMenu.Content>
            </ContextMenu.Portal>
          </ContextMenu.Root>
        )}
      </div>
      {!compact && edges.overflow && (
        <button
          type="button"
          aria-label="向右滚动标签"
          title="向右滚动标签"
          disabled={edges.end}
          onClick={() => scrollTabs(1)}
          className={arrowClass}
        >
          <ChevronRight aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </div>
  )
}
