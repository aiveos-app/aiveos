import { SessionMark, SessionPalette } from '../SessionColors'
import { memo, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, FileCode2, FileImage, FileVideo, GitBranch, Globe, Settings, X } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import type { SessionStatus } from '@aiveos/protocol'
import type { WorkbenchTab } from '../../lib/workbench'
import { isImageFile, isVideoFile } from '../../lib/fileImage'
import { shortPath } from '../../lib/format'
import { useSessionStatus } from '../../lib/sessionStatus'
import { useSessionUnread } from '../../lib/sessionUnread'
import { getRunnerSocket } from '../../lib/ws'
import { BotIcon, isBotChatTab } from '../BotIcon'
import ProviderIcon from '../ProviderIcon'

function TabStatusDot({ tab, status, unread }: { tab: WorkbenchTab; status?: SessionStatus; unread: boolean }) {
  if (tab.kind !== 'chat') return null
  if (status === 'working') {
    return <span className="size-1.5 shrink-0 motion-safe:animate-pulse rounded-full bg-success" title="执行中" />
  }
  if (status === 'waitingApproval' || status === 'waitingInput') {
    return <span className="size-1.5 shrink-0 rounded-full bg-warning" title="等待处理" />
  }
  if (status === 'error') {
    return <span className="size-1.5 shrink-0 rounded-full bg-destructive" title="出错" />
  }
  if (unread) {
    return <span className="size-1.5 shrink-0 rounded-full bg-primary" title="未读" />
  }
  return null
}

function TabIcon({ tab }: { tab: WorkbenchTab }) {
  const cls = 'size-3.5 shrink-0 text-muted-foreground'
  switch (tab.kind) {
    case 'chat':
      return isBotChatTab(tab) ? (
        <BotIcon icon={tab.botIcon} className="size-4" />
      ) : (
        <ProviderIcon provider={tab.provider} className="size-4" />
      )
    case 'file':
      return isVideoFile(tab.path) ? (
        <FileVideo className={cls} strokeWidth={1.5} />
      ) : isImageFile(tab.path) ? (
        <FileImage className={cls} strokeWidth={1.5} />
      ) : (
        <FileCode2 className={cls} strokeWidth={1.5} />
      )
    case 'preview':
      return <Globe className={cls} />
    case 'diff':
      return <GitBranch className={cls} strokeWidth={1.5} />
    case 'settings':
      return <Settings className={cls} strokeWidth={1.5} />
  }
}

const MENU_ITEM_CLASS =
  'flex cursor-default select-none items-center rounded px-2.5 py-1.5 text-xs outline-none data-[highlighted]:bg-accent data-[disabled]:opacity-50'

const WorkbenchTabItem = memo(function WorkbenchTabItem({
  tab,
  index,
  tabs,
  isActive,
  isSecondary,
  compact,
  defaultScope,
  contextPath,
  contextRunner,
  pathLabel,
  runnerName,
  activeRef,
  menuContainer,
  onSelect,
  onClose,
  onCloseTabs,
  onRevealSession,
  onRevealFile,
  onCloseAll,
  onClosePane,
  onSplit,
  onRevealActiveTab,
  onSyncScroll,
  onFocusSelectedTab,
}: {
  tab: WorkbenchTab
  index: number
  tabs: WorkbenchTab[]
  isActive: boolean
  isSecondary: boolean
  compact: boolean
  defaultScope: string
  contextPath?: string
  contextRunner?: string
  pathLabel?: string
  runnerName?: (id?: string) => string | undefined
  activeRef?: RefObject<HTMLDivElement | null>
  menuContainer: HTMLElement | null
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onCloseTabs: (ids: string[]) => void
  onRevealSession: (threadId: string, runnerId?: string) => void
  onRevealFile?: (path: string, runnerId?: string) => void
  onCloseAll: (id: string) => void
  onClosePane?: () => void
  onSplit?: (id: string) => void
  onRevealActiveTab: () => void
  onSyncScroll: () => void
  onFocusSelectedTab: () => void
}) {
  const tabScope = tab.runnerId ?? defaultScope
  const chatThreadId = tab.kind === 'chat' ? tab.threadId : ''
  const liveStatusRaw = useSessionStatus(tabScope, chatThreadId)
  const liveStatus = tab.kind === 'chat' ? (liveStatusRaw ?? tab.status) : undefined
  const isUnread = useSessionUnread(tabScope, chatThreadId)
  const showInactiveUnread = isUnread && !isActive && !isSecondary

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          ref={isActive ? activeRef : undefined}
          role="tab"
          aria-selected={isActive}
          tabIndex={isActive ? 0 : -1}
          title={[
            tab.title,
            showInactiveUnread ? '未读' : undefined,
            tab.runnerId && runnerName?.(tab.runnerId),
            isActive && contextPath,
          ]
            .filter(Boolean)
            .join('\n')}
          onClick={() => {
            onSelect(tab.id)
            if (isActive) {
              onRevealActiveTab()
              onSyncScroll()
            }
          }}
          onMouseDown={(e) => {
            if (e.button === 1) {
              e.preventDefault()
              onClose(tab.id)
            }
          }}
          onKeyDown={(e) => {
            if (e.currentTarget !== e.target || e.altKey || e.ctrlKey || e.metaKey) return
            const indexByKey: Record<string, number> = {
              ArrowLeft: (index + tabs.length - 1) % tabs.length,
              ArrowRight: (index + 1) % tabs.length,
              Home: 0,
              End: tabs.length - 1,
            }
            const next = indexByKey[e.key]
            if (next !== undefined) {
              e.preventDefault()
              onSelect(tabs[next].id)
              onFocusSelectedTab()
            } else if (e.key === 'Delete') {
              e.preventDefault()
              onClose(tab.id)
              onFocusSelectedTab()
            } else if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onSelect(tab.id)
            }
          }}
          className={`workbench-tab group relative flex h-9 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors select-none ${compact ? 'min-w-0 flex-1' : 'max-w-[260px] shrink-0'} ${
            isActive
              ? 'bg-[var(--workbench-selection)] font-medium text-foreground'
              : isSecondary
                ? 'bg-secondary/50 text-foreground/85 ring-1 ring-border/70'
                : showInactiveUnread
                  ? 'font-medium text-foreground/95 hover:bg-secondary/40'
                  : 'text-muted-foreground hover:bg-secondary/40 hover:text-foreground'
          }`}
        >
          {tab.kind === 'chat' && <SessionMark id={tab.threadId} scope={tab.runnerId} edge="top" />}
          <TabIcon tab={tab} />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{tab.title}</span>
            {isActive && (contextRunner || pathLabel) && (
              <span
                className="flex min-w-0 items-baseline gap-1 overflow-hidden text-[10px] leading-tight font-normal text-muted-foreground"
                title={[contextRunner, contextPath].filter(Boolean).join(' · ')}
              >
                {contextRunner && (
                  <span className="max-w-full shrink-0 truncate font-medium text-foreground/80">{contextRunner}</span>
                )}
                {pathLabel && (
                  <span className="min-w-0 truncate font-mono">
                    {contextRunner && <span aria-hidden="true">· </span>}
                    {pathLabel}
                  </span>
                )}
              </span>
            )}
          </span>
          <TabStatusDot tab={tab} status={liveStatus} unread={showInactiveUnread} />
          <button
            type="button"
            tabIndex={isActive ? 0 : -1}
            aria-label={`关闭 ${tab.title}`}
            onClick={(e) => {
              e.stopPropagation()
              onClose(tab.id)
            }}
            className={`ml-0.5 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-raised hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100 ${isActive || isSecondary ? 'opacity-100' : 'opacity-0'}`}
          >
            <X className="size-3" strokeWidth={1.75} />
          </button>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal container={menuContainer}>
        <ContextMenu.Content
          aria-label="标签页操作"
          collisionPadding={8}
          className="z-50 min-w-36 rounded-lg border border-border bg-popover p-1 text-foreground shadow-xl"
        >
          {tab.kind === 'chat' && (
            <>
              <SessionPalette id={tab.threadId} scope={tab.runnerId} />
              <ContextMenu.Item
                className={MENU_ITEM_CLASS}
                onSelect={() => {
                  onSelect(tab.id)
                  onRevealSession(tab.threadId, tab.runnerId)
                }}
              >
                {isBotChatTab(tab) ? '在左侧定位 Bot' : '在左侧定位会话'}
              </ContextMenu.Item>
              <ContextMenu.Item
                className={MENU_ITEM_CLASS}
                onSelect={() =>
                  void getRunnerSocket(tabScope).setSessionUnread(tab.threadId, !isUnread, {
                    manual: !isUnread,
                  })
                }
              >
                {isUnread ? '标为已读' : '标为未读'}
              </ContextMenu.Item>
              <ContextMenu.Separator className="my-1 h-px bg-border" />
            </>
          )}
          {(tab.kind === 'file' || (tab.kind === 'diff' && tab.path)) && onRevealFile && (
            <>
              <ContextMenu.Item
                className={MENU_ITEM_CLASS}
                onSelect={() => {
                  onSelect(tab.id)
                  if (tab.path) onRevealFile(tab.path, tab.runnerId)
                }}
              >
                在左侧资源管理器中定位
              </ContextMenu.Item>
              <ContextMenu.Separator className="my-1 h-px bg-border" />
            </>
          )}
          <ContextMenu.Item className={MENU_ITEM_CLASS} onSelect={() => onClose(tab.id)}>
            关闭标签页
          </ContextMenu.Item>
          <ContextMenu.Item
            className={MENU_ITEM_CLASS}
            disabled={index === 0}
            onSelect={() => onCloseTabs(tabs.slice(0, index).map((item) => item.id))}
          >
            关闭左侧标签页
          </ContextMenu.Item>
          <ContextMenu.Item
            className={MENU_ITEM_CLASS}
            disabled={index === tabs.length - 1}
            onSelect={() => onCloseTabs(tabs.slice(index + 1).map((item) => item.id))}
          >
            关闭右侧标签页
          </ContextMenu.Item>
          <ContextMenu.Item
            className={MENU_ITEM_CLASS}
            disabled={tabs.length === 1}
            onSelect={() => onCloseTabs(tabs.filter((item) => item.id !== tab.id).map((item) => item.id))}
          >
            关闭其他标签页
          </ContextMenu.Item>
          {tab.kind !== 'settings' && (
            <>
              {onSplit && !isActive && (
                <ContextMenu.Item className={MENU_ITEM_CLASS} onSelect={() => onSplit(tab.id)}>
                  在新分屏中打开
                </ContextMenu.Item>
              )}
              <ContextMenu.Item className={MENU_ITEM_CLASS} onSelect={() => onCloseAll(tab.id)}>
                {tab.kind === 'chat' ? '关闭全部 Agent 标签' : '关闭全部文件标签'}
              </ContextMenu.Item>
            </>
          )}
          {onClosePane && (
            <>
              <ContextMenu.Separator className="my-1 h-px bg-border" />
              <ContextMenu.Item className={MENU_ITEM_CLASS} onSelect={onClosePane}>
                收起此分屏
              </ContextMenu.Item>
            </>
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
})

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
                <ContextMenu.Item className={MENU_ITEM_CLASS} onSelect={onClosePane}>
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
