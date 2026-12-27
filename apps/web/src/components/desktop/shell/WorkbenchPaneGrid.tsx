import type { CSSProperties, RefObject } from 'react'
import { FolderOpen, Plus, Terminal as TerminalIcon } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import type { Project, SessionSummary } from '@aiveos/protocol'
import { RunnerScopeContext } from '../../../lib/runnerScope'
import type { WorkbenchTab } from '../../../lib/workbench'
import { paneWorkingDirectory } from '../../../lib/workbenchContext'
import WorkbenchContextMenu, { MENU_ITEM } from '../WorkbenchContextMenu'
import { PaneContentMenu } from '../WorkbenchLayoutMenu'
import WorkbenchSplitDivider, { columnTracks } from '../WorkbenchSplitDivider'
import WorkbenchTabs from '../WorkbenchTabs'
import { EmptyWorkbench } from './WorkbenchChrome'
import { WorkbenchPane, type WorkbenchPanePages, type WorkbenchSettingsTarget } from './WorkbenchPane'

const EMPTY_PANE_TABS: WorkbenchTab[] = []

export function WorkbenchPaneGrid({
  editorRef,
  paneIds,
  splitDirection,
  mixedSplit,
  agentFirst,
  savedRatio,
  gridColumnRatio,
  gridRowRatio,
  columnCount,
  widths,
  visibleTabs,
  cachedTabs,
  paneTabsByIndex,
  collapsedPanes,
  focusedPane,
  tabs,
  tabScrollOffsets,
  knownRunnerIds,
  primaryRunner,
  hasRunnerSnapshot,
  scopedRunnerName,
  runnerName,
  workspace,
  projects,
  canAddPane,
  portalContainer,
  terminalOpen,
  mod,
  pages,
  settingsTarget,
  onFocusPane,
  onClosePane,
  onBrowseForPane,
  onSelectTab,
  onShowTabInPane,
  onCloseTab,
  onCloseTabs,
  onRevealSession,
  onRevealFile,
  onCloseAllTabs,
  onSplitTab,
  onCreateSession,
  onShowFiles,
  onToggleTerminal,
  onLogout,
  onSelectSession,
  onSetSplitRatio,
  onSetColumnRatio,
  onSetGridRatio,
}: {
  editorRef: RefObject<HTMLElement | null>
  paneIds: (string | null)[]
  splitDirection: 'auto' | 'horizontal' | 'vertical'
  mixedSplit: boolean
  agentFirst: boolean
  savedRatio: number | null
  gridColumnRatio: number | null
  gridRowRatio: number | null
  columnCount: 3 | 4 | null
  widths: number[] | null
  visibleTabs: (WorkbenchTab | undefined)[]
  cachedTabs: WorkbenchTab[]
  paneTabsByIndex: WorkbenchTab[][]
  collapsedPanes: boolean[]
  focusedPane: number
  tabs: WorkbenchTab[]
  tabScrollOffsets: RefObject<number[]>
  knownRunnerIds?: Set<string>
  primaryRunner: string
  hasRunnerSnapshot: boolean
  scopedRunnerName: string
  runnerName: (id?: string) => string | undefined
  workspace: string
  projects: Project[]
  canAddPane: boolean
  portalContainer: HTMLElement | null
  terminalOpen: boolean
  mod: string
  pages: WorkbenchPanePages
  settingsTarget?: WorkbenchSettingsTarget
  onFocusPane: (index: number) => void
  onClosePane: (index: number) => void
  onBrowseForPane: (kind: 'agents' | 'files', index: number) => void
  onSelectTab: (id: string) => void
  onShowTabInPane: (index: number, id: string) => void
  onCloseTab: (id: string) => void
  onCloseTabs: (ids: string[]) => void
  onRevealSession: (threadId: string, runnerId?: string) => void
  onRevealFile: (path: string, runnerId?: string) => void
  onCloseAllTabs: (id: string) => void
  onSplitTab: (id: string) => void
  onCreateSession: () => void
  onShowFiles: () => void
  onToggleTerminal: () => void
  onLogout: () => void
  onSelectSession: (session: SessionSummary, runnerId?: string) => void
  onSetSplitRatio: (ratio: number | null, mixed: boolean) => void
  onSetColumnRatio: (columnCount: 3 | 4, index: number, ratio: number | null) => void
  onSetGridRatio: (axis: 'column' | 'row', ratio: number | null) => void
}) {
  return (
    <main
      ref={editorRef}
      tabIndex={-1}
      className="workbench-panes min-h-0 flex-1 overflow-hidden"
      data-count={paneIds.length}
      data-direction={splitDirection}
      data-mixed={mixedSplit}
      data-agent-first={agentFirst}
      style={
        {
          '--workbench-saved-ratio': savedRatio ?? undefined,
          '--workbench-saved-column': gridColumnRatio ?? undefined,
          '--workbench-saved-row': gridRowRatio ?? undefined,
          '--workbench-saved-columns': widths ? columnTracks(widths) : undefined,
        } as CSSProperties
      }
    >
      {visibleTabs.map(
        (tab, index) =>
          !tab && (
            <section
              key={`empty-${index}`}
              aria-label={`空白分屏 ${index + 1}`}
              data-slot={index}
              data-focused={focusedPane === index}
              inert={collapsedPanes[index]}
              onPointerDownCapture={() => onFocusPane(index)}
              onFocusCapture={() => onFocusPane(index)}
              className="workbench-pane flex min-h-0 min-w-0 flex-col overflow-hidden"
            >
              {paneIds.length > 1 && (
                <WorkbenchContextMenu
                  label="分屏操作"
                  container={portalContainer}
                  trigger={
                    <div
                      data-focused={focusedPane === index}
                      className="workbench-pane-header flex h-[38px] shrink-0 items-center justify-end gap-1 border-b border-border bg-[var(--workbench-toolbar)] px-1.5"
                    >
                      <span className="mr-auto pl-2 text-xs text-muted-foreground">空白分屏</span>
                      <PaneContentMenu
                        index={index}
                        tabs={tabs}
                        current={null}
                        container={portalContainer}
                        onBrowse={onBrowseForPane}
                      />
                    </div>
                  }
                >
                  <ContextMenu.Item className={MENU_ITEM} onSelect={() => onClosePane(index)}>
                    收起此分屏
                  </ContextMenu.Item>
                </WorkbenchContextMenu>
              )}
              {paneIds.length === 1 && tabs.length > 0 && (
                <div className="workbench-pane-header flex min-h-10 shrink-0 items-center border-b border-border bg-[var(--workbench-toolbar)]">
                  <WorkbenchTabs
                    tabs={tabs}
                    paneIndex={index}
                    scrollOffsets={tabScrollOffsets}
                    activeTabId={null}
                    secondaryTabId={null}
                    onSelect={onSelectTab}
                    onClose={onCloseTab}
                    onCloseTabs={onCloseTabs}
                    onRevealSession={onRevealSession}
                    onRevealFile={onRevealFile}
                    onCloseAll={onCloseAllTabs}
                    onSplit={canAddPane ? onSplitTab : undefined}
                    menuContainer={portalContainer}
                  />
                </div>
              )}
              <div className="min-h-0 flex-1 overflow-hidden">
                <EmptyWorkbench
                  workspace={workspace}
                  actions={[
                    {
                      label: '新建会话',
                      icon: <Plus className="size-4" />,
                      run: onCreateSession,
                      disabled: !projects.length,
                    },
                    { label: '浏览工作区文件', icon: <FolderOpen className="size-4" />, run: onShowFiles },
                    {
                      label: terminalOpen ? '收起终端' : '打开终端',
                      icon: <TerminalIcon className="size-4" />,
                      run: onToggleTerminal,
                      key: `${mod}J`,
                    },
                  ]}
                />
              </div>
            </section>
          ),
      )}
      {[...visibleTabs, ...cachedTabs].map((tab, index) => {
        if (!tab) return null
        if (tab.kind === 'settings' && tab.runnerId && knownRunnerIds && !knownRunnerIds.has(tab.runnerId)) {
          return null
        }
        const visible = index < visibleTabs.length
        const collapsed = visible && collapsedPanes[index]
        const paneTabs = visible ? (paneTabsByIndex[index] ?? EMPTY_PANE_TABS) : EMPTY_PANE_TABS
        const paneRunnerName = hasRunnerSnapshot ? runnerName(tab.runnerId ?? primaryRunner) : scopedRunnerName
        return (
          <section
            key={tab.id}
            aria-label={[tab.title, tab.runnerId && runnerName(tab.runnerId)].filter(Boolean).join(' · ')}
            data-slot={visible ? index : undefined}
            data-focused={visible && focusedPane === index}
            data-pane={tab.kind === 'chat' ? 'agent' : 'editor'}
            hidden={!visible}
            inert={!visible || collapsed}
            className="workbench-pane flex min-h-0 min-w-0 flex-col overflow-hidden"
            onFocusCapture={() => {
              if (visible) onFocusPane(index)
            }}
            onPointerDownCapture={() => {
              if (visible) onFocusPane(index)
            }}
          >
            <RunnerScopeContext.Provider value={tab.runnerId ?? primaryRunner}>
              <WorkbenchPane
                tab={tab}
                visible={visible && !collapsed}
                showHeader={visible}
                paneIndex={index}
                paneCount={paneIds.length}
                tabs={tabs}
                paneTabs={paneTabs}
                scrollOffsets={tabScrollOffsets}
                contextPath={paneWorkingDirectory(tab, workspace, projects)}
                contextRunner={paneRunnerName}
                defaultScope={primaryRunner}
                runnerName={runnerName}
                canAddPane={canAddPane}
                menuContainer={portalContainer}
                focused={visible && focusedPane === index}
                pages={pages}
                onSelectTab={onSelectTab}
                onShowTabInPane={onShowTabInPane}
                onCloseTab={onCloseTab}
                onCloseTabs={onCloseTabs}
                onRevealSession={onRevealSession}
                onRevealFile={onRevealFile}
                onCloseAllTabs={onCloseAllTabs}
                onClosePane={onClosePane}
                onSplitTab={onSplitTab}
                onBrowseForPane={onBrowseForPane}
                onLogout={onLogout}
                onSelectSession={onSelectSession}
                settingsTarget={tab.kind === 'settings' ? settingsTarget : undefined}
              />
            </RunnerScopeContext.Provider>
          </section>
        )
      })}
      {paneIds.length === 2 && (
        <WorkbenchSplitDivider
          key="two-pane-divider"
          axis="auto"
          onSave={(ratio) =>
            onSetSplitRatio(ratio === null ? null : mixedSplit && agentFirst ? ratio : 1 - ratio, mixedSplit)
          }
        />
      )}
      {columnCount &&
        widths &&
        widths
          .slice(0, -1)
          .map((_, index) => (
            <WorkbenchSplitDivider
              key={`columns-${columnCount}-${index}`}
              axis="column"
              column={{ index, widths }}
              onSave={(ratio) => onSetColumnRatio(columnCount, index, ratio)}
            />
          ))}
      {paneIds.length >= 3 && !columnCount && (
        <>
          <WorkbenchSplitDivider axis="column" onSave={(ratio) => onSetGridRatio('column', ratio)} />
          <WorkbenchSplitDivider axis="row" onSave={(ratio) => onSetGridRatio('row', ratio)} />
        </>
      )}
    </main>
  )
}
