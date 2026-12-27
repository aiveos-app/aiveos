import '@xterm/xterm/css/xterm.css'
import { useCallback, useRef, useState } from 'react'
import DirectoryPickerSheet from '../components/DirectoryPickerSheet'
import Sheet from '../components/Sheet'
import { Button } from '../components/ui/button'
import type { TerminalPageProps } from '../lib/pageContracts'
import { useRunnerId } from '../lib/runnerScope'
import { terminalSessionKey } from '../lib/terminalSession'
import { useWorkbenchStore } from '../lib/workbench'
import { useWorkspaceStore } from '../lib/workspace'
import { TerminalHeader } from './terminal/TerminalHeader'
import { TerminalTouchBar } from './terminal/TerminalTouchBar'
import { useTerminalConnection } from './terminal/useTerminalConnection'

export type { TerminalPageProps } from '../lib/pageContracts'

export default function TerminalPage({
  terminalKey,
  initialCwd,
  initialShell,
  embedded = false,
  visible = true,
  inputEnabled = true,
  touchControls = !embedded,
  autoFocus = true,
  onStatusChange,
}: TerminalPageProps = {}) {
  const runnerId = useRunnerId()
  const [preview, setPreview] = useState<string>()
  const previewTab = useWorkbenchStore((s) => s.openPreviewTab)
  const storageKey = terminalSessionKey(runnerId, terminalKey)
  const defaultCwd = useWorkspaceStore((state) => state.defaultCwd)
  const projects = useWorkspaceStore((state) => state.projects)
  const workspaceLoaded = useWorkspaceStore((state) => state.loaded)
  const [selectedDirectory, setSelectedDirectory] = useState<{ runnerId: string; path: string }>()
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const launchCwd = useRef(initialCwd)
  if (embedded && !launchCwd.current) launchCwd.current = initialCwd || defaultCwd
  const requestedCwd = embedded
    ? launchCwd.current || defaultCwd
    : selectedDirectory?.runnerId === runnerId
      ? selectedDirectory.path
      : defaultCwd
  const canConnect = Boolean(requestedCwd) && Boolean(workspaceLoaded || initialCwd)

  const [moreKeys, setMoreKeys] = useState(false)
  const [confirmRestart, setConfirmRestart] = useState(false)
  const handleInputDisabled = useCallback(() => setConfirmRestart(false), [])

  const {
    containerRef,
    reportedCwd,
    status,
    error,
    notice,
    shell,
    cwd,
    ctrlArmed,
    inputAllowed,
    acceptingInput,
    canSendInput,
    setCtrl,
    sendInput,
    retryNow,
    onReopen,
    resetSessionForDirectoryChange,
  } = useTerminalConnection({
    runnerId,
    storageKey,
    requestedCwd,
    canConnect,
    initialShell,
    embedded,
    visible,
    inputEnabled,
    autoFocus,
    onStatusChange,
    onPreviewDetected: setPreview,
    onInputDisabled: handleInputDisabled,
  })

  return (
    <div className="h-full flex flex-col overflow-hidden bg-background">
      <TerminalHeader
        embedded={embedded}
        visible={visible}
        status={status}
        error={error}
        notice={notice}
        shell={shell}
        workspaceLoaded={workspaceLoaded}
        requestedCwd={requestedCwd}
        moreKeys={moreKeys}
        inputAllowed={inputAllowed}
        preview={preview}
        runnerId={runnerId}
        reportedCwd={reportedCwd.current}
        onPickDirectory={() => setPickingDirectory(true)}
        onToggleMoreKeys={() => setMoreKeys((previous) => !previous)}
        onRestartClick={() => (status === 'open' ? setConfirmRestart(true) : onReopen())}
        onReopen={onReopen}
        onOpenPreviewTab={(target) => previewTab({ runnerId, cwd: reportedCwd.current, target }, { inSecondary: true })}
        onDismissPreview={() => setPreview(undefined)}
      />

      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden px-1 pt-1" />

      {/* Phone keyboards have no Esc/Ctrl/arrows — this row is what makes the
          terminal usable at all on a touch device. */}
      {touchControls && (
        <TerminalTouchBar
          embedded={embedded}
          ctrlArmed={ctrlArmed}
          moreKeys={moreKeys}
          acceptingInput={acceptingInput}
          onToggleCtrl={() => canSendInput() && setCtrl(!ctrlArmed)}
          onToggleMoreKeys={() => setMoreKeys((previous) => !previous)}
          onSendInput={sendInput}
        />
      )}

      {!embedded && acceptingInput && confirmRestart && (
        <Sheet title="重开终端" onClose={() => setConfirmRestart(false)}>
          <div className="space-y-4 px-4 pt-2 pb-4">
            <p className="text-sm leading-relaxed text-muted-foreground">当前终端内的进程会结束，并启动新的 Shell。</p>
            <Button
              type="button"
              variant="destructive"
              className="h-12 w-full"
              onClick={() => {
                setConfirmRestart(false)
                onReopen()
              }}
            >
              确认重开
            </Button>
          </div>
        </Sheet>
      )}

      {!embedded && pickingDirectory && (
        <DirectoryPickerSheet
          key={runnerId}
          projects={projects}
          initialPath={cwd || requestedCwd}
          title="选择新终端目录"
          onClose={() => setPickingDirectory(false)}
          onSelect={(path) => {
            setPickingDirectory(false)
            if (path === cwd) return
            resetSessionForDirectoryChange()
            setSelectedDirectory({ runnerId, path })
            retryNow()
          }}
        />
      )}
    </div>
  )
}
