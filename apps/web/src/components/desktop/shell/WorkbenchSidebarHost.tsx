import { lazy, Suspense, useCallback, useEffect, useRef } from 'react'
import { Link2, Unlink2 } from 'lucide-react'
import type { MemoItem, MemoSummary, RunnerInfo, SessionStatus, SessionSummary } from '@aiveos/protocol'
import { RunnerScopeContext } from '../../../lib/runnerScope'
import type { WorkbenchRunnerSnapshot } from '../../../lib/runtime'
import { SIDEBAR_MAX, SIDEBAR_MIN, type SidebarTab, type WorkbenchTab } from '../../../lib/workbench'
import type { WorkbenchApproval, WorkbenchSession } from '../../../lib/workbenchRunners'
import { parentPath } from '../../../lib/workspace'
import FileUploadQueue from '../../FileUploadQueue'
import CompactSessionRow from '../CompactSessionRow'
import DesktopAgentSidebar from '../DesktopAgentSidebar'
import { useDesktopSessionActions } from '../DesktopSessionActions'
import { PaneFallback, SIDEBAR_LABELS } from './WorkbenchChrome'

const GitPanel = lazy(() => import('../../GitPanel'))
const DesktopFileSidebar = lazy(() => import('../DesktopFileSidebar'))
const DesktopBotsSidebar = lazy(() => import('../DesktopBotsSidebar'))
const DesktopMemosSidebar = lazy(() => import('../DesktopMemosSidebar'))

function DesktopFavoritesSidebar({
  activeTab,
  visibleSessions,
  primaryRunner,
  runnerName,
  onSelectSession,
}: {
  activeTab?: WorkbenchTab
  visibleSessions: { threadId: string; runnerId: string }[]
  primaryRunner: string
  runnerName: (scope: string) => string | undefined
  onSelectSession: (session: SessionSummary, scope: string) => void
}) {
  const { favorites } = useDesktopSessionActions()
  return (
    <section aria-label="收藏会话" className="scroll-y min-h-0 flex-1 px-2 py-1">
      {favorites.length === 0 ? (
        <p className="px-2 py-8 text-center text-xs text-muted-foreground">在会话右键菜单中选择「收藏」</p>
      ) : (
        <ul className="space-y-0.5">
          {favorites.map(({ scope, session }) => {
            const selected =
              activeTab?.kind === 'chat' &&
              activeTab.threadId === session.id &&
              (activeTab.runnerId ?? primaryRunner) === scope
            const secondary =
              !selected && visibleSessions.some((entry) => entry.threadId === session.id && entry.runnerId === scope)
            return (
              <CompactSessionRow
                key={JSON.stringify([scope, session.id])}
                scope={scope}
                session={session}
                selected={selected}
                secondary={secondary}
                runnerName={runnerName(scope)}
                showDirectory
                onSelect={() => onSelectSession(session, scope)}
              />
            )
          })}
        </ul>
      )}
    </section>
  )
}

export function WorkbenchSidebarHost({
  sidebarOpen,
  sidebarTab,
  sidebarWidth,
  workspace,
  portalContainer,
  enabledRunners,
  runnerSnapshot,
  snapshot,
  primaryRunner,
  focusRunnerId,
  scopedRunnerName,
  activeTab,
  activeFile,
  visibleThreadIds,
  visibleSessions,
  canAddPane,
  creatingSession,
  requestedTarget,
  revealTarget,
  botRevealTarget,
  fileRevealTarget,
  filesVisited,
  botsVisited,
  memosVisited,
  explorerFollowSession,
  explorerRunnerId,
  explorerRoot,
  explorerAgent,
  explorerTabRunner,
  lastExplorerPath,
  explorerDefaultCwd,
  sessions,
  approvals,
  runnerName,
  setSidebarWidth,
  setSidebarTab,
  setExplorerLocation,
  setCreatingSession,
  setRequestedTarget,
  setGitCount,
  openFileTab,
  openDiffTab,
  openChatTab,
  updateChatTabMeta,
  closeChatTab,
  onSelectSession,
  onRunnerRenamed,
  onOpenExplorerFile,
  onOpenMemoTab,
  onNavigateMemoTarget,
}: {
  sidebarOpen: boolean
  sidebarTab: SidebarTab
  sidebarWidth: number
  workspace: string
  portalContainer: HTMLElement | null
  enabledRunners?: RunnerInfo[]
  runnerSnapshot?: WorkbenchRunnerSnapshot
  snapshot?: WorkbenchRunnerSnapshot
  primaryRunner: string
  focusRunnerId: string
  scopedRunnerName: string
  activeTab?: WorkbenchTab
  activeFile?: Extract<WorkbenchTab, { kind: 'file' }>
  visibleThreadIds: string[]
  visibleSessions: { threadId: string; runnerId: string }[]
  canAddPane: boolean
  creatingSession: boolean
  requestedTarget?: { scope: string; cwd: string }
  revealTarget?: { runnerId: string; threadId: string }
  botRevealTarget?: { threadId: string; seq: number }
  fileRevealTarget?: { runnerId: string; path: string; seq: number }
  filesVisited: boolean
  botsVisited: boolean
  memosVisited: boolean
  explorerFollowSession: boolean
  explorerRunnerId: string
  explorerRoot: string
  explorerAgent?: WorkbenchTab
  explorerTabRunner?: string
  lastExplorerPath: string
  explorerDefaultCwd: string
  sessions: WorkbenchSession[]
  approvals: WorkbenchApproval[]
  runnerName: (id?: string) => string | undefined
  setSidebarWidth: (width: number) => void
  setSidebarTab: (tab: SidebarTab) => void
  setExplorerLocation: (follow: boolean, runnerId: string, path: string) => void
  setCreatingSession: (creating: boolean) => void
  setRequestedTarget: (target?: { scope: string; cwd: string }) => void
  setGitCount: (count: number) => void
  openFileTab: (
    file: { path: string; title?: string; line?: number; runnerId?: string },
    options?: { split?: boolean; inSecondary?: boolean; targetPane?: number },
  ) => void
  openDiffTab: (
    diff: {
      path?: string
      directory?: boolean
      runnerId?: string
      git?: { repo: string; cwd?: string; threadId?: string; base?: string; staged?: boolean; status?: string }
    },
    options?: { inSecondary?: boolean },
  ) => void
  openChatTab: (chat: {
    threadId: string
    title?: string
    provider?: string
    cwd?: string
    status?: SessionStatus
    isBot?: boolean
    botIcon?: string
    runnerId?: string
  }) => void
  updateChatTabMeta: (
    threadId: string,
    patch: Partial<{ title: string; botIcon: string; isBot: boolean }>,
    runnerId?: string,
  ) => void
  closeChatTab: (threadId: string, runnerId?: string) => void
  onSelectSession: (session: WorkbenchSession, sourceRunner?: string) => void
  onRunnerRenamed: (id: string, name: string) => void
  onOpenExplorerFile: (path: string, name: string, line?: number) => void
  onOpenMemoTab: (item: MemoItem | MemoSummary, split?: boolean) => void
  onNavigateMemoTarget: (item: MemoItem | MemoSummary) => void
}) {
  const sidebarRef = useRef<HTMLElement>(null)
  const { memoList } = useDesktopSessionActions()
  const memoSession =
    activeTab?.kind === 'chat' && (activeTab.runnerId ?? primaryRunner) === focusRunnerId ? activeTab : undefined
  const sidebarDrag = useRef<{ x: number; width: number; next: number } | null>(null)
  const sidebarDragFrame = useRef<number | null>(null)

  const finishSidebarDrag = useCallback(
    (save: boolean) => {
      const drag = sidebarDrag.current
      sidebarDrag.current = null
      if (sidebarDragFrame.current !== null) cancelAnimationFrame(sidebarDragFrame.current)
      sidebarDragFrame.current = null
      if (drag && save && drag.next !== sidebarWidth) setSidebarWidth(drag.next)
      sidebarRef.current?.style.removeProperty('--workbench-live-sidebar-width')
    },
    [setSidebarWidth, sidebarWidth],
  )

  useEffect(
    () => () => {
      if (sidebarDragFrame.current !== null) cancelAnimationFrame(sidebarDragFrame.current)
    },
    [],
  )

  return (
    <aside
      ref={sidebarRef}
      aria-label="工作区侧边栏"
      style={{ width: `var(--workbench-live-sidebar-width, ${sidebarWidth}px)` }}
      className={`${sidebarOpen ? 'flex' : 'hidden'} relative shrink-0 flex-col border-r border-border bg-[var(--workbench-sidebar)]`}
    >
      <div className="flex h-[38px] shrink-0 items-center justify-between gap-2 px-3">
        <h2 className="text-xs font-semibold">{SIDEBAR_LABELS[sidebarTab]}</h2>
        {sidebarTab === 'agents' && (
          <span title={workspace} className="truncate font-mono text-[10px] text-muted-foreground">
            {workspace.split(/[\\/]/).filter(Boolean).at(-1)}
          </span>
        )}
        {sidebarTab === 'files' && (
          <div className="flex shrink-0 items-center">
            <FileUploadQueue
              onLocate={(job) => {
                if (!job.entry) return
                const directory = job.entry.type === 'directory' ? job.entry.path : parentPath(job.entry.path)
                setExplorerLocation(false, job.runnerId, directory)
                setSidebarTab('files')
                if (job.entry.type === 'file') {
                  openFileTab({
                    path: job.entry.path,
                    title: job.entry.name,
                    runnerId: runnerSnapshot ? job.runnerId : undefined,
                  })
                }
              }}
            />
            <button
              type="button"
              aria-pressed={explorerFollowSession}
              title={explorerFollowSession ? '取消跟随会话目录' : '跟随当前会话目录'}
              onClick={() =>
                setExplorerLocation(
                  !explorerFollowSession,
                  explorerRunnerId,
                  explorerRoot || lastExplorerPath || explorerDefaultCwd,
                )
              }
              className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-primary/10 aria-pressed:text-primary"
            >
              {explorerFollowSession ? <Link2 className="size-3.5" /> : <Unlink2 className="size-3.5" />}
              跟随会话
            </button>
          </div>
        )}
      </div>
      <div hidden={sidebarTab !== 'agents'} className="min-h-0 flex-1 overflow-hidden">
        <DesktopAgentSidebar
          revealTarget={revealTarget}
          menuContainer={portalContainer}
          runners={enabledRunners}
          defaultRunnerId={primaryRunner}
          activeRunnerId={focusRunnerId}
          activeThreadId={activeTab?.kind === 'chat' ? activeTab.threadId : null}
          visibleThreadIds={visibleThreadIds}
          visibleSessions={visibleSessions}
          creating={creatingSession}
          requestedTarget={requestedTarget}
          setCreating={(value) => {
            if (!value) setRequestedTarget(undefined)
            setCreatingSession(value)
          }}
          onSelectSession={onSelectSession}
          onRunnerRenamed={onRunnerRenamed}
        />
      </div>
      {sidebarTab === 'git' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <RunnerScopeContext.Provider value={explorerRunnerId}>
            <Suspense fallback={<PaneFallback />}>
              <GitPanel
                key={JSON.stringify([explorerRunnerId, explorerRoot])}
                root={explorerRoot}
                runnerName={runnerName(explorerRunnerId) || scopedRunnerName}
                onCount={setGitCount}
                threadId={
                  explorerAgent?.kind === 'chat' &&
                  explorerAgent.cwd === explorerRoot &&
                  (explorerAgent.runnerId ?? primaryRunner) === explorerRunnerId
                    ? explorerAgent.threadId
                    : undefined
                }
                onOpenDiff={(path, directory, git) =>
                  openDiffTab({ path, directory, git, runnerId: explorerTabRunner }, { inSecondary: true })
                }
                onCreateSessionInDir={(cwd) => {
                  setRequestedTarget({ scope: explorerRunnerId, cwd })
                  setSidebarTab('agents')
                  setCreatingSession(true)
                }}
              />
            </Suspense>
          </RunnerScopeContext.Provider>
        </div>
      )}
      <div hidden={sidebarTab !== 'bots'} className="min-h-0 flex-1 overflow-hidden">
        {(botsVisited || sidebarTab === 'bots') && (
          <Suspense fallback={<PaneFallback />}>
            <DesktopBotsSidebar
              visible={sidebarOpen && sidebarTab === 'bots'}
              runners={enabledRunners ?? snapshot?.data.filter((runner) => runner.workbenchEnabled !== false) ?? []}
              defaultRunnerId={primaryRunner}
              activeThreadId={activeTab?.kind === 'chat' ? activeTab.threadId : null}
              revealTarget={botRevealTarget}
              sessions={sessions}
              approvals={approvals}
              runnerName={(id) =>
                (runnerSnapshot ?? snapshot)?.data.find((runner) => runner.id === (id ?? primaryRunner))?.name ?? id
              }
              onSyncBotTab={(chat) =>
                updateChatTabMeta(
                  chat.sessionId,
                  { title: chat.title, botIcon: chat.icon ?? '', isBot: true },
                  runnerSnapshot ? chat.runnerId : undefined,
                )
              }
              onCloseBotTab={(chat) => closeChatTab(chat.sessionId, runnerSnapshot ? chat.runnerId : undefined)}
              onSelectSessionId={(id, rId) => {
                const matched = sessions.find(
                  (session) => session.id === id && (session.runnerId ?? primaryRunner) === (rId ?? primaryRunner),
                )
                if (matched) onSelectSession(matched)
                else
                  openChatTab({
                    threadId: id,
                    title: '会话',
                    runnerId: runnerSnapshot ? (rId ?? primaryRunner) : undefined,
                  })
              }}
              onOpenBotChat={(chat) =>
                openChatTab({
                  threadId: chat.sessionId,
                  title: chat.title,
                  provider: chat.provider,
                  cwd: chat.cwd,
                  status: chat.status,
                  isBot: true,
                  botIcon: chat.icon,
                  runnerId: runnerSnapshot ? chat.runnerId : undefined,
                })
              }
            />
          </Suspense>
        )}
      </div>
      {sidebarTab === 'favorites' && (
        <DesktopFavoritesSidebar
          activeTab={activeTab}
          visibleSessions={visibleSessions}
          primaryRunner={primaryRunner}
          runnerName={(scope) => runnerName(scope) || scopedRunnerName}
          onSelectSession={onSelectSession}
        />
      )}
      <div hidden={sidebarTab !== 'memos'} className="min-h-0 flex-1 overflow-hidden">
        {(memosVisited || sidebarTab === 'memos') && (
          <Suspense fallback={<PaneFallback />}>
            <DesktopMemosSidebar
              key={memoList?.seq}
              initialTarget={memoList}
              visible={sidebarOpen && sidebarTab === 'memos'}
              runners={enabledRunners ?? snapshot?.data.filter((runner) => runner.workbenchEnabled !== false)}
              activeMemoId={activeTab?.kind === 'memo' ? activeTab.memoId : null}
              menuContainer={portalContainer}
              focusContext={{
                runnerId: focusRunnerId,
                runnerName: runnerName(focusRunnerId) || scopedRunnerName,
                projectPath: memoSession
                  ? memoSession.cwd
                  : explorerRunnerId === focusRunnerId
                    ? explorerRoot
                    : undefined,
                sessionId: memoSession?.threadId,
                sessionTitle: memoSession?.title,
              }}
              runnerName={(id) => runnerName(id) || scopedRunnerName}
              onOpenMemoTab={onOpenMemoTab}
              onNavigateTarget={onNavigateMemoTarget}
            />
          </Suspense>
        )}
      </div>
      <div hidden={sidebarTab !== 'files'} className="min-h-0 flex-1 overflow-hidden">
        {(filesVisited || sidebarTab === 'files') && (
          <RunnerScopeContext.Provider value={explorerRunnerId}>
            <Suspense fallback={<PaneFallback />}>
              <DesktopFileSidebar
                rootPath={explorerRoot}
                followSession={explorerFollowSession}
                runnerName={runnerName(explorerRunnerId) || scopedRunnerName}
                waitingForSession={explorerFollowSession && Boolean(explorerAgent) && !explorerRoot}
                onChangeRoot={(path) => setExplorerLocation(false, explorerRunnerId, path)}
                visible={sidebarOpen && sidebarTab === 'files'}
                revealTarget={fileRevealTarget?.runnerId === explorerRunnerId ? fileRevealTarget : undefined}
                canSplit={canAddPane}
                activeFilePath={
                  activeFile && (activeFile.runnerId ?? primaryRunner) === explorerRunnerId ? activeFile.path : null
                }
                onOpenFile={onOpenExplorerFile}
                onSplitFile={(path, name) =>
                  openFileTab({ path, title: name, runnerId: explorerTabRunner }, { split: true })
                }
                onOpenDiff={(path, directory) => {
                  setSidebarTab('git')
                  openDiffTab(
                    { path, directory, runnerId: explorerTabRunner, git: { repo: explorerRoot } },
                    { inSecondary: true },
                  )
                }}
              />
            </Suspense>
          </RunnerScopeContext.Provider>
        )}
      </div>
      <hr
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="调整侧边栏宽度"
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={sidebarWidth}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          sidebarDrag.current = { x: event.clientX, width: sidebarWidth, next: sidebarWidth }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const drag = sidebarDrag.current
          if (!drag) return
          drag.next = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, drag.width + event.clientX - drag.x))
          if (sidebarDragFrame.current !== null) return
          sidebarDragFrame.current = requestAnimationFrame(() => {
            sidebarDragFrame.current = null
            sidebarRef.current?.style.setProperty('--workbench-live-sidebar-width', `${drag.next}px`)
          })
        }}
        onPointerUp={() => finishSidebarDrag(true)}
        onPointerCancel={() => finishSidebarDrag(false)}
        onLostPointerCapture={() => finishSidebarDrag(false)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          setSidebarWidth(sidebarWidth + (event.key === 'ArrowRight' ? 16 : -16))
        }}
        className="absolute inset-y-0 -right-1 z-20 h-full w-2 touch-none cursor-col-resize border-0 hover:bg-primary/25 focus-visible:bg-primary/25"
      />
    </aside>
  )
}
