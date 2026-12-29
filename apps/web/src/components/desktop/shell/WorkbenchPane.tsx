import {
  type ComponentType,
  lazy,
  memo,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react'
import type { RunnerInfo, SessionStatus, SessionSummary } from '@aiveos/protocol'
import type { FileRef } from '../../../lib/fileLink'
import { useWorkbenchStore, type WorkbenchTab } from '../../../lib/workbench'
import { useWorkspaceStore } from '../../../lib/workspace'
import type { FilePaneView } from '../DesktopFilePane'
import { PaneContentMenu } from '../WorkbenchLayoutMenu'
import WorkbenchTabs from '../WorkbenchTabs'
import { PaneFallback } from './WorkbenchChrome'

const PreviewPane = lazy(() => import('../../PortPreviewSheet').then((mod) => ({ default: mod.PreviewPane })))
const ArtifactPane = lazy(() => import('../../ArtifactPane'))
const MemoPane = lazy(() => import('../../memos/MemoPane'))

export interface WorkbenchSettingsTarget {
  runners: readonly RunnerInfo[]
  onSelectRunner: (runnerId: string) => void
  onRunnerRemoved: (runnerId: string) => void
}

export interface WorkbenchPanePages {
  Chat: ComponentType<{
    threadId: string
    embedded: boolean
    visible: boolean
    toolbarHost: HTMLDivElement | null
    onViewState: (viewState: 'loading' | 'ready' | 'readOnly' | 'error') => void
    onSessionMeta: (session: SessionSummary, status: SessionStatus) => void
    onOpenFileTab: (ref: FileRef) => void
    onSelectSession: (session: SessionSummary) => void
    onExit: () => void
  }>
  Files: ComponentType<{
    embedded: boolean
    visible: boolean
    toolbarHost: HTMLDivElement | null
    fixedView: FilePaneView
    line?: number
    onOpenFileTab: (filePath: string, title: string, line?: number) => void
    onOpenDiffTab: (filePath?: string, isDirectory?: boolean) => void
  }>
  Settings: ComponentType<{
    onLogout: () => void
    embedded: boolean
    target?: WorkbenchSettingsTarget
  }>
}

export const WorkbenchPane = memo(function WorkbenchPane({
  tab,
  visible,
  showHeader,
  paneIndex,
  paneCount,
  tabs,
  paneTabs,
  scrollOffsets,
  contextPath,
  contextRunner,
  defaultScope,
  runnerName,
  canAddPane,
  menuContainer,
  focused,
  pages,
  onSelectTab,
  onShowTabInPane,
  onCloseTab,
  onCloseTabs,
  onRevealSession,
  onRevealFile,
  onCloseAllTabs,
  onClosePane,
  onSplitTab,
  onBrowseForPane,
  onLogout,
  onSelectSession,
  settingsTarget,
}: {
  tab: WorkbenchTab
  visible: boolean
  showHeader: boolean
  paneIndex: number
  paneCount: number
  tabs: WorkbenchTab[]
  paneTabs: WorkbenchTab[]
  scrollOffsets: RefObject<number[]>
  contextPath?: string
  contextRunner?: string
  defaultScope: string
  runnerName: (id?: string) => string | undefined
  canAddPane: boolean
  menuContainer: HTMLElement | null
  focused: boolean
  pages: WorkbenchPanePages
  onSelectTab: (id: string) => void
  onShowTabInPane: (index: number, id: string) => void
  onCloseTab: (id: string) => void
  onCloseTabs: (ids: string[]) => void
  onRevealSession: (threadId: string, runnerId?: string) => void
  onRevealFile: (path: string, runnerId?: string) => void
  onCloseAllTabs: (id: string) => void
  onClosePane: (index: number) => void
  onSplitTab: (id: string) => void
  onBrowseForPane: (kind: 'agents' | 'files', index: number) => void
  onLogout: () => void
  onSelectSession: (session: SessionSummary, runnerId?: string) => void
  settingsTarget?: WorkbenchSettingsTarget
}) {
  const { Chat, Files, Settings } = pages
  const openFileTab = useWorkbenchStore((s) => s.openFileTab)
  const openDiffTab = useWorkbenchStore((s) => s.openDiffTab)
  const updatePreview = useWorkbenchStore((s) => s.updatePreview)
  const onPreviewAddress = useCallback((address: string) => updatePreview(tab.id, address), [updatePreview, tab.id])
  const updateChatTabMeta = useWorkbenchStore((s) => s.updateChatTabMeta)
  const closeTab = useWorkbenchStore((s) => s.closeTab)
  const setSidebarTab = useWorkbenchStore((s) => s.setSidebarTab)
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null)
  const runnerId = tab.runnerId
  const loadWorkspace = useWorkspaceStore((state) => state.load)
  useEffect(() => {
    if (tab.kind !== 'chat') void loadWorkspace()
  }, [loadWorkspace, tab.kind])
  const threadId = tab.kind === 'chat' ? tab.threadId : undefined
  const path = tab.kind === 'file' || tab.kind === 'diff' ? tab.path : undefined
  const fileName = tab.kind === 'file' ? tab.title : undefined
  const git = tab.kind === 'diff' ? tab.git : undefined
  const directory = tab.kind === 'diff' ? tab.directory : undefined
  const fixedView = useMemo(() => {
    if (path !== undefined && fileName !== undefined) return { kind: 'file' as const, path, name: fileName }
    if (tab.kind === 'diff') return { kind: 'diff' as const, path, directory, git }
    return undefined
  }, [path, fileName, tab.kind, directory, git])
  const handleViewState = useCallback(
    (viewState: 'loading' | 'ready' | 'readOnly' | 'error') => {
      if (threadId) updateChatTabMeta(threadId, { viewState }, runnerId)
    },
    [threadId, runnerId, updateChatTabMeta],
  )
  const handleSessionMeta = useCallback(
    (session: SessionSummary, status: SessionStatus) => {
      updateChatTabMeta(
        session.id,
        {
          title: session.title || '对话',
          provider: session.provider,
          status,
          cwd: session.cwd,
        },
        runnerId,
      )
    },
    [runnerId, updateChatTabMeta],
  )
  const openChatFile = useCallback(
    (ref: FileRef) => openFileTab({ path: ref.path, line: ref.line ?? undefined, runnerId }, { inSecondary: true }),
    [openFileTab, runnerId],
  )
  const handleSelectChatSession = useCallback(
    (session: SessionSummary) => onSelectSession(session, runnerId),
    [onSelectSession, runnerId],
  )
  const handleOpenFileTab = useCallback(
    (filePath: string, title: string, line?: number) => openFileTab({ path: filePath, title, line, runnerId }),
    [openFileTab, runnerId],
  )
  const handleOpenDiffTab = useCallback(
    (filePath?: string, isDirectory?: boolean) => openDiffTab({ path: filePath, directory: isDirectory, runnerId }),
    [openDiffTab, runnerId],
  )
  const exitChat = useCallback(() => {
    closeTab(tab.id)
    setSidebarTab('agents')
  }, [closeTab, setSidebarTab, tab.id])
  const handleSelectPaneTab = useCallback(
    (id: string) => (paneCount === 1 ? onSelectTab(id) : onShowTabInPane(paneIndex, id)),
    [paneCount, paneIndex, onSelectTab, onShowTabInPane],
  )
  const handleCloseThisPane = useCallback(() => onClosePane(paneIndex), [onClosePane, paneIndex])

  return (
    <>
      {showHeader && (
        <div
          data-focused={focused}
          className="workbench-pane-header flex min-h-10 shrink-0 flex-wrap items-center gap-x-1 border-b border-border bg-[var(--workbench-toolbar)] pr-1"
        >
          <WorkbenchTabs
            tabs={paneCount === 1 ? tabs : paneTabs}
            paneIndex={paneIndex}
            scrollOffsets={scrollOffsets}
            compact={paneCount > 1 && paneTabs.length === 1}
            contextPath={contextPath}
            contextRunner={tab.kind === 'chat' ? contextRunner : undefined}
            defaultScope={defaultScope}
            runnerName={runnerName}
            label={
              paneTabs.some((item) => (item.kind === 'chat') !== (tab.kind === 'chat'))
                ? '分屏标签'
                : tab.kind === 'chat'
                  ? 'Agent 会话标签'
                  : '文件标签'
            }
            activeTabId={tab.id}
            secondaryTabId={null}
            onSelect={handleSelectPaneTab}
            onClose={onCloseTab}
            onCloseTabs={onCloseTabs}
            onRevealSession={onRevealSession}
            onRevealFile={onRevealFile}
            onCloseAll={onCloseAllTabs}
            onClosePane={paneCount > 1 ? handleCloseThisPane : undefined}
            onSplit={canAddPane ? onSplitTab : undefined}
            menuContainer={menuContainer}
          />
          {paneCount > 1 && (
            <PaneContentMenu
              index={paneIndex}
              tabs={tabs}
              current={tab.id}
              container={menuContainer}
              onBrowse={onBrowseForPane}
            />
          )}
          {tab.kind !== 'settings' && (
            <div
              ref={setToolbarHost}
              className="workbench-pane-tools flex min-w-0 shrink-0 items-center justify-end gap-1"
            />
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <Suspense fallback={<PaneFallback />}>
          {threadId ? (
            <Chat
              threadId={threadId}
              embedded
              visible={visible}
              toolbarHost={toolbarHost}
              onViewState={handleViewState}
              onSessionMeta={handleSessionMeta}
              onOpenFileTab={openChatFile}
              onSelectSession={handleSelectChatSession}
              onExit={exitChat}
            />
          ) : tab.kind === 'preview' ? (
            <PreviewPane
              key={tab.revision}
              onAddress={onPreviewAddress}
              target={tab.target}
              cwd={tab.cwd}
              threadId={tab.threadId}
            />
          ) : tab.kind === 'artifact' ? (
            <ArtifactPane
              threadId={tab.threadId}
              artifactId={tab.artifactId}
              runnerId={runnerId}
              cwd={tab.cwd}
              fallbackTitle={tab.title}
              desktop
              onOpenFile={openChatFile}
            />
          ) : tab.kind === 'memo' ? (
            <MemoPane
              memoId={tab.memoId}
              runnerName={runnerName}
              activeContext={{ runnerId: contextRunner ?? defaultScope, cwd: contextPath }}
              onNavigateTarget={(item) => {
                if (item.target.type === 'session') onRevealSession(item.target.sessionId, item.target.runnerId)
                else if (item.target.type === 'project') onRevealFile(item.target.projectPath, item.target.runnerId)
              }}
              onClose={() => closeTab(tab.id)}
            />
          ) : fixedView ? (
            <Files
              embedded
              visible={visible}
              toolbarHost={toolbarHost}
              fixedView={fixedView}
              line={tab.kind === 'file' ? tab.line : undefined}
              onOpenFileTab={handleOpenFileTab}
              onOpenDiffTab={handleOpenDiffTab}
            />
          ) : (
            <Settings onLogout={onLogout} embedded target={settingsTarget} />
          )}
        </Suspense>
      </div>
    </>
  )
})
