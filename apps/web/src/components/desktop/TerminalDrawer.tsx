import { type ComponentType, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RunnerInfo } from '@aiveos/protocol'
import { useStore } from 'zustand'
import { TERMINAL_MAX, TERMINAL_MIN, useWorkbenchStore, useWorkbenchStoreApi } from '../../lib/workbench'
import { getRunnerWorkspaceStore } from '../../lib/workspace'
import { RunnerScopeContext, useRunnerId } from '../../lib/runnerScope'
import { terminalSessionKey } from '../../lib/terminalSession'
import { getRunnerApi } from '../../lib/api'
import type { TerminalPageProps, TerminalStatus } from '../../lib/pageContracts'
import DirectoryPickerSheet from '../DirectoryPickerSheet'
import {
  directoryName,
  TERMINAL_TOOLBAR_BUTTON,
  type TerminalMeta,
  type TerminalScope,
  terminalScopeKey,
} from './terminal/terminalUtils'
import { TerminalToolbar } from './terminal/TerminalToolbar'

const TerminalPane = memo(function TerminalPane({
  TerminalPage,
  id,
  runnerId,
  online,
  active,
  inputEnabled,
  initialCwd,
  initialShell,
  onStatusChange,
}: {
  TerminalPage: ComponentType<TerminalPageProps>
  id: string
  runnerId: string
  online: boolean
  active: boolean
  inputEnabled: boolean
  initialCwd?: string
  initialShell?: string
  onStatusChange: (id: string, status: TerminalStatus, label: string, cwd: string, shell: string, pid?: number) => void
}) {
  useEffect(() => {
    if (online) void getRunnerWorkspaceStore(runnerId).getState().load()
  }, [runnerId, online])

  const reportStatus = useCallback(
    (status: TerminalStatus, label: string, cwd: string, shell: string, pid?: number) =>
      onStatusChange(id, status, label, cwd, shell, pid),
    [id, onStatusChange],
  )
  return (
    <div hidden={!active} inert={!active} className="h-full w-full">
      <RunnerScopeContext.Provider value={runnerId}>
        <TerminalPage
          terminalKey={id}
          initialCwd={initialCwd}
          initialShell={initialShell}
          embedded
          visible={active}
          inputEnabled={inputEnabled}
          onStatusChange={reportStatus}
        />
      </RunnerScopeContext.Provider>
    </div>
  )
})

export default function TerminalDrawer({
  TerminalPage,
  contextCwd,
  contextRunnerId,
  contextPending = false,
  runners,
}: {
  TerminalPage: ComponentType<TerminalPageProps>
  contextCwd?: string
  contextRunnerId?: string
  contextPending?: boolean
  runners?: readonly RunnerInfo[]
}) {
  const defaultRunnerId = useRunnerId()
  const workbenchStore = useWorkbenchStoreApi()
  const terminalOpen = useWorkbenchStore((s) => s.terminalOpen)
  const terminalHeight = useWorkbenchStore((s) => s.terminalHeight)
  const terminalMaximized = useWorkbenchStore((s) => s.terminalMaximized)
  const savedTerminals = useWorkbenchStore((s) => s.terminals)
  const activeTerminalId = useWorkbenchStore((s) => s.activeTerminalId)
  const setTerminalOpen = useWorkbenchStore((s) => s.setTerminalOpen)
  const setTerminalHeight = useWorkbenchStore((s) => s.setTerminalHeight)
  const toggleTerminalMaximized = useWorkbenchStore((s) => s.toggleTerminalMaximized)
  const addTerminal = useWorkbenchStore((s) => s.addTerminal)
  const renameTerminal = useWorkbenchStore((s) => s.renameTerminal)
  const closeTerminal = useWorkbenchStore((s) => s.closeTerminal)
  const setActiveTerminal = useWorkbenchStore((s) => s.setActiveTerminal)
  const followPane = useWorkbenchStore((s) => s.terminalFollowPane)
  const setFollowPane = useWorkbenchStore((s) => s.setTerminalFollowPane)
  const openTerminalFor = useWorkbenchStore((s) => s.openTerminalFor)
  const updateTerminalCwd = useWorkbenchStore((s) => s.updateTerminalCwd)
  const tabs = useWorkbenchStore((s) => s.tabs)
  const runnerInfo = new Map(runners?.map((runner) => [runner.id, runner]))
  const terminals = runners
    ? savedTerminals.filter((term) => runnerInfo.has(term.runnerId ?? defaultRunnerId))
    : savedTerminals
  const activeTerminal = terminals.find((term) => term.id === activeTerminalId)
  const focusedRunnerId = contextRunnerId ?? defaultRunnerId
  const scopeRunnerId = activeTerminal ? (activeTerminal.runnerId ?? defaultRunnerId) : focusedRunnerId
  const activeWorkspace = useStore(getRunnerWorkspaceStore(scopeRunnerId), (s) => s.defaultCwd)
  const focusedWorkspace = useStore(getRunnerWorkspaceStore(focusedRunnerId), (s) => s.defaultCwd)
  const projects = useStore(getRunnerWorkspaceStore(scopeRunnerId), (s) => s.projects)
  const unified = Boolean(runners)
  const showRunner =
    runnerInfo.size > 1 ||
    focusedRunnerId !== defaultRunnerId ||
    terminals.some((term) => term.runnerId && term.runnerId !== defaultRunnerId)
  const focusedCwd = contextPending ? '' : contextCwd || (showRunner ? focusedWorkspace : '')
  const scopeCwd = activeTerminal?.cwd || (scopeRunnerId === focusedRunnerId && contextCwd) || activeWorkspace
  const scopeKey = terminalScopeKey(scopeRunnerId, scopeCwd)
  const focusedScopeKey = terminalScopeKey(focusedRunnerId, focusedCwd)
  const scopedTerminals = terminals.filter(
    (term) => terminalScopeKey(term.runnerId ?? defaultRunnerId, term.cwd || scopeCwd) === scopeKey,
  )
  const scopes = new Map<string, TerminalScope>()
  const addScope = (runnerId: string, cwd?: string) => {
    if (cwd) scopes.set(terminalScopeKey(runnerId, cwd), { runnerId, cwd })
  }
  addScope(scopeRunnerId, scopeCwd)
  for (const term of terminals) addScope(term.runnerId ?? defaultRunnerId, term.cwd)
  addScope(focusedRunnerId, focusedCwd)
  addScope(scopeRunnerId, activeWorkspace)
  for (const project of projects) addScope(scopeRunnerId, project.path)
  for (const tab of tabs) {
    const scope = tab.runnerId ?? defaultRunnerId
    if (tab.kind === 'chat' && (!runners || runnerInfo.has(scope))) addScope(scope, tab.cwd)
  }
  const differentDirectory = Boolean(focusedCwd && focusedScopeKey !== scopeKey)
  const focusMismatch = contextPending || focusedRunnerId !== scopeRunnerId || differentDirectory
  const waitingForFollow = followPane && focusMismatch
  const fixedContext = JSON.stringify([activeTerminalId, focusedScopeKey, contextPending])
  const [confirmedFixedContext, setConfirmedFixedContext] = useState<string>()
  const fixedMismatch = unified && !followPane && focusMismatch && confirmedFixedContext !== fixedContext
  const runnerName = (id: string) => runnerInfo.get(id)?.name ?? id
  const scopeOnline = runnerInfo.get(scopeRunnerId)?.online ?? !runners

  const [statusMap, setStatusMap] = useState<Record<string, TerminalMeta<TerminalStatus>>>({})
  const [availableShells, setAvailableShells] = useState<{ runnerId: string; shells: string[] }>()
  const shells = scopeOnline && availableShells?.runnerId === scopeRunnerId ? availableShells.shells : []
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null)
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const [visited, setVisited] = useState<string[]>([])
  const panel = useRef<HTMLElement>(null)
  const drag = useRef<{ y: number; height: number } | null>(null)
  const dragHeight = useRef<number | null>(null)
  const dragFrame = useRef<number | null>(null)

  // Bind a new, empty tab before its first PTY request. A restored shell
  // instead reports its own launch directory when it attaches.
  useLayoutEffect(() => {
    if (
      !terminalOpen ||
      waitingForFollow ||
      !activeTerminal ||
      activeTerminal.cwd ||
      !scopeCwd ||
      visited.includes(activeTerminal.id)
    )
      return
    try {
      if (!sessionStorage.getItem(terminalSessionKey(scopeRunnerId, activeTerminal.id))) {
        updateTerminalCwd(activeTerminal.id, scopeCwd)
      }
    } catch {
      // The ready message will supply the directory when storage is unavailable.
    }
  }, [terminalOpen, waitingForFollow, activeTerminal, scopeCwd, scopeRunnerId, visited, updateTerminalCwd])

  useEffect(() => {
    if (terminalOpen && !waitingForFollow)
      setVisited((previous) => (previous.includes(activeTerminalId) ? previous : [...previous, activeTerminalId]))
  }, [terminalOpen, waitingForFollow, activeTerminalId])

  useLayoutEffect(() => {
    if (terminalOpen && (waitingForFollow || !activeTerminal) && focusedCwd)
      openTerminalFor(focusedCwd, focusedRunnerId)
  }, [terminalOpen, waitingForFollow, activeTerminal, focusedCwd, focusedRunnerId, openTerminalFor])

  // A confirmation is only valid for the current terminal and focused context.
  useLayoutEffect(() => {
    setConfirmedFixedContext(undefined)
  }, [fixedContext, followPane, terminalOpen])

  useEffect(() => {
    if (!terminalOpen || !scopeOnline) return
    let disposed = false
    void getRunnerApi(scopeRunnerId)
      .features()
      .then((features) => {
        if (!disposed) setAvailableShells({ runnerId: scopeRunnerId, shells: features.terminalShells ?? [] })
      })
      .catch(() => {})
    return () => {
      disposed = true
    }
  }, [terminalOpen, scopeRunnerId, scopeOnline])

  function selectScope({ cwd, runnerId }: TerminalScope) {
    setFollowPane(false)
    openTerminalFor(cwd, runnerId)
  }

  useEffect(
    () => () => {
      if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current)
    },
    [],
  )

  const reportStatus = useCallback(
    (id: string, status: TerminalStatus, label: string, cwd: string, shell: string, pid?: number) => {
      // The PTY can report a canonical path that differs from the selected project path.
      const previousCwd = workbenchStore.getState().terminals.find((term) => term.id === id)?.cwd
      if (cwd && (!unified || !previousCwd)) updateTerminalCwd(id, cwd)
      setStatusMap((previous) => {
        const current = previous[id]
        return current?.status === status && current.label === label && current.shell === shell && current.pid === pid
          ? previous
          : { ...previous, [id]: { status, label, shell, pid } }
      })
    },
    [unified, updateTerminalCwd, workbenchStore],
  )

  function removeTerminal(id: string) {
    if (id === activeTerminalId && scopedTerminals.length === 1 && terminals.length > 1) setFollowPane(false)
    if (terminals.length > 1) {
      setVisited((previous) => previous.filter((terminalId) => terminalId !== id))
      setStatusMap((previous) => {
        const next = { ...previous }
        delete next[id]
        return next
      })
    }
    closeTerminal(id)
  }

  function finishDrag(save: boolean) {
    const height = dragHeight.current
    if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current)
    dragFrame.current = null
    drag.current = null
    dragHeight.current = null
    if (save && height !== null && height !== terminalHeight) setTerminalHeight(height)
    panel.current?.style.removeProperty('--terminal-drag-height')
  }

  if (!terminalOpen && visited.length === 0) return null

  return (
    <section
      ref={panel}
      aria-label="终端面板"
      style={{ height: terminalMaximized ? '65vh' : `var(--terminal-drag-height, ${terminalHeight}px)` }}
      className={`relative ${terminalOpen ? 'mt-2.5 flex' : 'hidden'} max-h-[70%] shrink-0 flex-col border-t border-[#262932] bg-background`}
    >
      {/* Drag resizer */}
      {!terminalMaximized && (
        <hr
          aria-orientation="horizontal"
          aria-label="调整终端高度"
          tabIndex={0}
          onPointerDown={(event) => {
            if (event.button !== 0) return
            drag.current = { y: event.clientY, height: panel.current?.getBoundingClientRect().height ?? terminalHeight }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const start = drag.current
            if (!start) return
            dragHeight.current = Math.min(TERMINAL_MAX, Math.max(TERMINAL_MIN, start.height + start.y - event.clientY))
            if (dragFrame.current !== null) return
            dragFrame.current = requestAnimationFrame(() => {
              dragFrame.current = null
              panel.current?.style.setProperty('--terminal-drag-height', `${dragHeight.current}px`)
            })
          }}
          onPointerUp={() => finishDrag(true)}
          onPointerCancel={() => finishDrag(false)}
          onLostPointerCapture={() => finishDrag(false)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
            event.preventDefault()
            setTerminalHeight(terminalHeight + (event.key === 'ArrowUp' ? 20 : -20))
          }}
          className="absolute inset-x-0 -top-1 z-20 h-2 touch-none cursor-row-resize border-0 hover:bg-primary/25 focus-visible:bg-primary/25"
        />
      )}

      <TerminalToolbar
        scopeRunnerId={scopeRunnerId}
        scopeCwd={scopeCwd}
        scopeKey={scopeKey}
        scopeOnline={scopeOnline}
        showRunner={showRunner}
        runnerName={runnerName}
        scopes={scopes}
        scopedTerminals={scopedTerminals}
        activeTerminalId={activeTerminalId}
        statusMap={statusMap}
        shells={shells}
        editing={editing}
        followPane={followPane}
        differentDirectory={differentDirectory}
        fixedMismatch={fixedMismatch}
        focusedCwd={focusedCwd}
        focusedRunnerId={focusedRunnerId}
        terminalMaximized={terminalMaximized}
        onSetPickingDirectory={setPickingDirectory}
        onSelectScope={selectScope}
        onSetActiveTerminal={setActiveTerminal}
        onSetEditing={setEditing}
        onRenameTerminal={renameTerminal}
        onRemoveTerminal={removeTerminal}
        onAddTerminal={addTerminal}
        onOpenTerminalFor={openTerminalFor}
        onSetFollowPane={setFollowPane}
        onToggleMaximized={toggleTerminalMaximized}
        onCloseDrawer={() => setTerminalOpen(false)}
      />

      {pickingDirectory && (
        <RunnerScopeContext.Provider value={scopeRunnerId}>
          <DirectoryPickerSheet
            projects={projects}
            initialPath={scopeCwd}
            title="选择终端目录"
            onClose={() => setPickingDirectory(false)}
            onSelect={(cwd) => {
              selectScope({ cwd, runnerId: scopeRunnerId })
              setPickingDirectory(false)
            }}
          />
        </RunnerScopeContext.Provider>
      )}

      {terminalOpen && fixedMismatch && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning/25 bg-warning/10 px-2.5 py-1.5">
          <p role="status" className="min-w-0 flex-1 text-[11px] text-warning" title={scopeCwd}>
            固定终端在 {runnerName(scopeRunnerId)} · {directoryName(scopeCwd)}，请确认执行目标。
          </p>
          {focusedCwd && (
            <button
              type="button"
              className={`${TERMINAL_TOOLBAR_BUTTON} text-foreground`}
              onClick={() => openTerminalFor(focusedCwd, focusedRunnerId)}
            >
              切换到当前会话的终端
            </button>
          )}
          <button
            type="button"
            className={TERMINAL_TOOLBAR_BUTTON}
            onClick={() => setConfirmedFixedContext(fixedContext)}
          >
            继续使用固定终端
          </button>
        </div>
      )}

      {/* Keep mounted terminals alive so switching tabs preserves PTY state */}
      <div className="relative min-h-0 flex-1">
        {terminalOpen && waitingForFollow && (
          <div role="status" className="flex h-full items-center justify-center text-xs text-muted-foreground">
            {contextPending ? '等待当前会话提供工作目录…' : `正在切换到 ${runnerName(focusedRunnerId)} 的终端…`}
          </div>
        )}
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">加载终端…</div>
          }
        >
          {terminals
            .filter(
              (term) =>
                (terminalOpen && !waitingForFollow && term.id === activeTerminalId) || visited.includes(term.id),
            )
            .map((term) => {
              const runnerId = term.runnerId ?? defaultRunnerId
              return (
                <TerminalPane
                  key={JSON.stringify([runnerId, term.id])}
                  TerminalPage={TerminalPage}
                  id={term.id}
                  runnerId={runnerId}
                  online={runnerInfo.get(runnerId)?.online ?? !runners}
                  active={terminalOpen && !waitingForFollow && term.id === activeTerminalId}
                  inputEnabled={!waitingForFollow && !fixedMismatch}
                  initialCwd={term.cwd || (runnerId === scopeRunnerId ? scopeCwd : undefined)}
                  initialShell={term.shell}
                  onStatusChange={reportStatus}
                />
              )
            })}
        </Suspense>
      </div>
    </section>
  )
}
