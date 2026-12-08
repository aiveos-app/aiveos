import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { runnerBase } from './lib/runner'
import { configureWorkbench, type WorkbenchRuntime } from './lib/runtime'

export type { RunnerSocket, WorkbenchRunnerSnapshot, WorkbenchRuntime } from './lib/runtime'
export {
  bindWorkbenchPeer,
  getWorkbenchPeerStats,
  openWorkbenchPeerSocket,
  requestWorkbenchPeer,
  waitForWorkbenchPeerStability,
  type WorkbenchPeer,
} from './lib/workbenchPeer'
export { api, ApiError, requestHub } from './lib/api'
export { runnerInstallScript } from './lib/runnerInstall'
export { default as RunnerInstallSheet } from './components/RunnerInstallSheet'
export { SheetPresentation } from './components/Sheet'
export { Button } from './components/ui/button'
export { Input } from './components/ui/input'
export { LoginForm } from './components/LoginForm'
export { InfoRow } from './components/InfoRow'
export { useDocumentTitle } from './lib/title'
export { useIsDesktop } from './lib/viewport'

export function mountWorkbench(root: HTMLElement, runtime: WorkbenchRuntime = {}) {
  configureWorkbench(runtime)
  createRoot(root).render(
    <StrictMode>
      <BrowserRouter basename={runnerBase || '/'}>
        <App />
      </BrowserRouter>
    </StrictMode>,
  )
}
