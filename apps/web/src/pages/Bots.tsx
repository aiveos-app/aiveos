import { useCallback, useContext, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import DesktopBotsSidebar from '../components/desktop/DesktopBotsSidebar'
import RunnerSelector from '../components/RunnerSelector'
import ToolbarRow from '../components/ToolbarRow'
import { runnerPath } from '../lib/runner'
import { SwitchRunnerContext, useRunnerId } from '../lib/runnerScope'
import { useRunnerSnapshot } from '../lib/runnerSnapshot'
import { workbenchRuntime } from '../lib/runtime'
import { useWorkbenchApprovals, useWorkbenchRunnerConnections, useWorkbenchSessions } from '../lib/workbenchRunners'

export default function Bots({ visible = true }: { visible?: boolean }) {
  const navigate = useNavigate()
  const runnerId = useRunnerId()
  const switchRunner = useContext(SwitchRunnerContext)
  const runnerSnapshot = useRunnerSnapshot()
  const isHosted = workbenchRuntime().transport?.handlesAllRequests === true

  const enabledRunners = useMemo(
    () => runnerSnapshot?.data.filter((runner) => runner.workbenchEnabled !== false) ?? [],
    [runnerSnapshot],
  )
  const defaultRunnerId = runnerId || runnerSnapshot?.default || enabledRunners[0]?.id || ''
  const unified = Boolean(runnerSnapshot)

  const sessionScopes = useMemo(() => {
    if (!unified) return [defaultRunnerId]
    const online = enabledRunners.filter((runner) => runner.online).map((runner) => runner.id)
    if (online.length) return online
    return defaultRunnerId ? [defaultRunnerId] : []
  }, [defaultRunnerId, enabledRunners, unified])

  useWorkbenchRunnerConnections(visible && isHosted && sessionScopes.length > 1 ? sessionScopes : [])
  const { sessions } = useWorkbenchSessions(sessionScopes, visible, unified)
  const approvals = useWorkbenchApprovals(sessionScopes)

  const runnerName = useCallback(
    (id?: string) => {
      if (!id) return undefined
      return enabledRunners.find((runner) => runner.id === id)?.name ?? (id === 'local' ? '本机' : id)
    },
    [enabledRunners],
  )

  const openSession = useCallback(
    (sessionId: string, targetRunnerId?: string) => {
      const chatPath = `/chat/${encodeURIComponent(sessionId)}`
      if (targetRunnerId && runnerId && targetRunnerId !== runnerId) {
        const nextUrl = runnerPath(chatPath, targetRunnerId)
        if (switchRunner) switchRunner(nextUrl)
        else window.location.assign(nextUrl)
        return
      }
      navigate(chatPath)
    },
    [navigate, runnerId, switchRunner],
  )

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-background">
      <header className="safe-top shrink-0 border-b border-border bg-background/95 backdrop-blur-xl">
        <ToolbarRow>
          <div className="mx-2 flex shrink-0 items-center text-[22px]">
            <h1 className="leading-7 font-semibold">Bots</h1>
          </div>
          <RunnerSelector compact showName />
        </ToolbarRow>
      </header>
      <div className="min-h-0 flex-1 overflow-hidden">
        <DesktopBotsSidebar
          mobile
          visible={visible}
          runners={enabledRunners}
          defaultRunnerId={defaultRunnerId}
          sessions={sessions}
          approvals={approvals}
          runnerName={runnerName}
          onSelectSessionId={openSession}
          onOpenBotChat={(chat) => openSession(chat.sessionId, chat.runnerId)}
        />
      </div>
    </div>
  )
}
