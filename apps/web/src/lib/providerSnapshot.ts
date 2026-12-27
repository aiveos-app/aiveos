import { getRunnerApi } from './api'
import { clearModelCache } from './modelCache'
import { runnerId } from './runner'
import { registerLogoutCleanup } from './runtime'

type ProviderSnapshot = Awaited<ReturnType<ReturnType<typeof getRunnerApi>['providers']>>
const FRESH_FOR_MS = 15_000
interface SnapshotEntry {
  snapshot?: ProviderSnapshot
  expiresAt: number
  pending?: Promise<ProviderSnapshot>
}
const entries = new Map<string, SnapshotEntry>()

export function getProviderSnapshot(scope = runnerId) {
  const entry = entries.get(scope)
  return entry && Date.now() < entry.expiresAt ? entry.snapshot : undefined
}

export function readProviderSnapshot(force = false, scope = runnerId): Promise<ProviderSnapshot> {
  const entry = entries.get(scope) ?? { expiresAt: 0 }
  if (entry.pending) return entry.pending
  if (!force && entry.snapshot && Date.now() < entry.expiresAt) return Promise.resolve(entry.snapshot)
  entry.pending = getRunnerApi(scope)
    .providers()
    .then((result) => {
      entry.snapshot = result
      entry.expiresAt = Date.now() + FRESH_FOR_MS
      return result
    })
    .finally(() => {
      entry.pending = undefined
    })
  entries.set(scope, entry)
  return entry.pending
}

const changes = new Set<(scope: string) => void>()
export function onProviderChange(listener: (scope: string) => void) {
  changes.add(listener)
  return () => {
    changes.delete(listener)
  }
}

export function clearProviderSnapshot(scope = runnerId, provider?: string) {
  entries.delete(scope)
  clearModelCache(scope, provider)
  for (const listener of changes) listener(scope)
}

export function clearProviderSnapshots() {
  entries.clear()
  clearModelCache()
}

registerLogoutCleanup(clearProviderSnapshots)
