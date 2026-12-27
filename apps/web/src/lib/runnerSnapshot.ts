import { useCallback, useSyncExternalStore } from 'react'
import { api } from './api'
import type { RunnerInfo } from './runner'
import { registerLogoutCleanup, syncRunnerWorkbench, type WorkbenchRunnerSnapshot } from './runtime'

type RunnerSnapshot = Awaited<ReturnType<typeof api.runners>>
let snapshot: RunnerSnapshot | undefined
let expiresAt = 0
let pending: Promise<RunnerSnapshot> | undefined
const listeners = new Set<() => void>()
export const subscribeRunnerSnapshot = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getRunnerSnapshot() {
  return snapshot
}

export function useRunnerSnapshot() {
  return useSyncExternalStore(subscribeRunnerSnapshot, getRunnerSnapshot, getRunnerSnapshot)
}

export function useRunnerSnapshotSelector<T>(selector: (current: RunnerSnapshot | undefined) => T): T {
  const getSelection = useCallback(() => selector(getRunnerSnapshot()), [selector])
  return useSyncExternalStore(subscribeRunnerSnapshot, getSelection, getSelection)
}

export function useRunnerName(id: string | undefined): string | undefined {
  return useRunnerSnapshotSelector(
    useCallback((current) => (id ? current?.data.find((runner) => runner.id === id)?.name : undefined), [id]),
  )
}

export function preferredRunner(snapshot: WorkbenchRunnerSnapshot): RunnerInfo | undefined {
  const enabled = snapshot.data.filter((runner) => runner.workbenchEnabled !== false)
  return (
    enabled.find((runner) => runner.id === snapshot.default) ?? enabled.find((runner) => runner.online) ?? enabled[0]
  )
}

export function publishRunnerSnapshot(result: RunnerSnapshot | undefined) {
  pending = undefined
  expiresAt = result ? Date.now() + 5_000 : 0
  const current = snapshot
  if (
    current &&
    result &&
    current.default === result.default &&
    current.data.length === result.data.length &&
    result.data.every((runner, index) => {
      const previous = current.data[index]
      return (
        runner.id === previous.id &&
        runner.name === previous.name &&
        runner.online === previous.online &&
        runner.managed === previous.managed &&
        runner.workbenchEnabled === previous.workbenchEnabled &&
        runner.offlinePeerIds?.join() === previous.offlinePeerIds?.join() &&
        runner.workbenchP2p === previous.workbenchP2p
      )
    })
  ) {
    // Keep volatile heartbeat timestamps fresh without triggering a global 5s re-render cascade.
    for (let i = 0; i < current.data.length; i++) {
      current.data[i].lastSeen = result.data[i].lastSeen
    }
    return
  }
  snapshot = result
  syncRunnerWorkbench(result?.data)
  for (const listener of listeners) listener()
}

export async function setRunnerWorkbenchEnabled(id: string, enabled: boolean) {
  const result = await api.setRunnerWorkbenchEnabled(id, enabled)
  if (!snapshot) return
  publishRunnerSnapshot({
    ...snapshot,
    data: snapshot.data.map((runner) => (runner.id === id ? { ...runner, ...result } : runner)),
  })
}

export function readRunnerSnapshot(refresh = false): Promise<RunnerSnapshot> {
  if (refresh) {
    expiresAt = 0
    pending = undefined
  }
  if (pending) return pending
  if (snapshot && Date.now() < expiresAt) return Promise.resolve(snapshot)
  const request = api
    .runners()
    .then((result) => {
      if (pending === request) publishRunnerSnapshot(result)
      return snapshot ?? result
    })
    .finally(() => {
      if (pending === request) pending = undefined
    })
  pending = request
  return request
}

export function clearRunnerSnapshot() {
  publishRunnerSnapshot(undefined)
}

registerLogoutCleanup(clearRunnerSnapshot)
