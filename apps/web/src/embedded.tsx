import { SessionColorError } from './components/SessionColors'
import { StrictMode, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Router,
  UNSAFE_createBrowserHistory as createBrowserHistory,
  UNSAFE_createHashHistory as createHashHistory,
} from 'react-router-dom'
import App from './App'
import { scopeFromPath } from './lib/runner'
import { RunnerScopeContext, SwitchRunnerContext } from './lib/runnerScope'
import { configureWorkbench, workbenchRuntime, type WorkbenchRuntime } from './lib/runtime'

export type {
  DownloadHostTarget,
  RunnerSocket,
  SpeechHostProvider,
  WorkbenchRunnerSnapshot,
  WorkbenchRuntime,
} from './lib/runtime'
export {
  bindWorkbenchPeer,
  getWorkbenchPeerStats,
  openWorkbenchPeerSocket,
  requestWorkbenchPeer,
  waitForWorkbenchPeerStability,
  type WorkbenchPeer,
} from './lib/workbenchPeer'
export { runLogoutCleanups } from './lib/runtime'
export { useNotificationPrefs } from './lib/notificationPrefs'
export { api, ApiError, requestHub } from './lib/api'
export { wakeRunnerSockets } from './lib/ws'
export { runnerInstallScript } from './lib/runnerInstall'
export { default as RunnerInstallSheet } from './components/RunnerInstallSheet'
export { SheetPresentation } from './components/Sheet'
export { Button } from './components/ui/button'
export { Input } from './components/ui/input'
export { LoginForm } from './components/LoginForm'
export { InfoRow } from './components/InfoRow'
export { useDocumentTitle } from './lib/title'
export { useIsDesktop } from './lib/viewport'

// Update the route prefix and the Runner context in the same render, including Back/Forward.
function WorkbenchRouter({ historyMode = 'browser' }: { historyMode?: 'browser' | 'hash' }) {
  const [history] = useState(() =>
    historyMode === 'hash' ? createHashHistory({ v5Compat: true }) : createBrowserHistory({ v5Compat: true }),
  )
  const [route, setRoute] = useState(() => ({ action: history.action, location: history.location }))
  useLayoutEffect(() => history.listen(setRoute), [history])
  const scope = scopeFromPath(route.location.pathname)
  return (
    <Router
      basename={scope ? '/r/' + scope : '/'}
      navigator={history}
      location={route.location}
      navigationType={route.action}
    >
      <SwitchRunnerContext.Provider value={history.push}>
        <RunnerScopeContext.Provider value={scope}>
          <App />
          <SessionColorError />
        </RunnerScopeContext.Provider>
      </SwitchRunnerContext.Provider>
    </Router>
  )
}

export function mountWorkbench(root: HTMLElement, runtime: WorkbenchRuntime = {}) {
  configureWorkbench(runtime)
  const reactRoot = createRoot(root)
  reactRoot.render(
    <StrictMode>
      <WorkbenchRouter historyMode={workbenchRuntime().historyMode} />
    </StrictMode>,
  )
  return {
    unmount() {
      reactRoot.unmount()
    },
  }
}
