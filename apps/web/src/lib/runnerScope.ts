import { createContext, useCallback, useContext } from 'react'
import { runnerId, runnerPath } from './runner'

export const RunnerScopeContext = createContext(runnerId)

export const SwitchRunnerContext = createContext<((url: string) => void) | undefined>(undefined)

export function useRunnerId() {
  return useContext(RunnerScopeContext)
}

export function useRunnerPath() {
  const scope = useRunnerId()
  return useCallback((path: string) => runnerPath(path, scope), [scope])
}
