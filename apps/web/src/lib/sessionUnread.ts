import { create } from 'zustand'
import { registerLogoutCleanup } from './runtime'

const EMPTY_SET: ReadonlySet<string> = new Set()

function unreadKey(scope: string, threadId: string): string {
  return `${scope}:${threadId}`
}

export const useSessionUnreadStore = create<{
  saved: Map<string, Set<string>>
  supported: Set<string>
  manuallyMarked: Set<string>
}>(() => ({
  saved: new Map(),
  supported: new Set(),
  manuallyMarked: new Set(),
}))

export function receiveSessionUnreadSnapshot(scope: string, threadIds: string[]): void {
  const nextSet = new Set(threadIds.filter((id) => typeof id === 'string' && id.length > 0))
  useSessionUnreadStore.setState(({ saved, supported, manuallyMarked }) => {
    const nextManual = new Set(manuallyMarked)
    const prefix = `${scope}:`
    for (const key of manuallyMarked) {
      if (key.startsWith(prefix) && !nextSet.has(key.slice(prefix.length))) {
        nextManual.delete(key)
      }
    }
    return {
      saved: new Map(saved).set(scope, nextSet),
      supported: new Set(supported).add(scope),
      manuallyMarked: nextManual,
    }
  })
}

export function receiveSessionUnread(
  scope: string,
  threadId: string,
  unread: boolean,
  opts?: { manual?: boolean; fromServer?: boolean },
): void {
  if (!threadId) return
  const key = unreadKey(scope, threadId)
  useSessionUnreadStore.setState(({ saved, supported, manuallyMarked }) => {
    const currentSet = saved.get(scope)
    const has = currentSet?.has(threadId) ?? false
    const nextManual = new Set(manuallyMarked)
    if (unread && opts?.manual) {
      nextManual.add(key)
    } else if (!unread) {
      nextManual.delete(key)
    }
    const nextSupported = opts?.fromServer ? new Set(supported).add(scope) : supported
    if (has === unread && nextManual.size === manuallyMarked.size && nextSupported === supported) {
      return {}
    }
    const nextSet = new Set(currentSet)
    if (unread) nextSet.add(threadId)
    else nextSet.delete(threadId)
    return {
      saved: new Map(saved).set(scope, nextSet),
      supported: nextSupported,
      manuallyMarked: nextManual,
    }
  })
}

export function applyLocalClearAllUnread(scope: string, threadIds?: string[]): void {
  useSessionUnreadStore.setState(({ saved, manuallyMarked }) => {
    const currentSet = saved.get(scope)
    if (!currentSet?.size) return {}
    const nextSet = new Set(currentSet)
    const nextManual = new Set(manuallyMarked)
    let changed = false
    if (Array.isArray(threadIds)) {
      for (const id of threadIds) {
        if (nextSet.delete(id)) changed = true
        nextManual.delete(unreadKey(scope, id))
      }
    } else {
      nextSet.clear()
      changed = true
      const prefix = `${scope}:`
      for (const key of manuallyMarked) {
        if (key.startsWith(prefix)) nextManual.delete(key)
      }
    }
    if (!changed && nextManual.size === manuallyMarked.size) return {}
    return {
      saved: new Map(saved).set(scope, nextSet),
      manuallyMarked: nextManual,
    }
  })
}

export function clearManuallyMarkedUnread(scope: string, threadId: string): void {
  const key = unreadKey(scope, threadId)
  if (!useSessionUnreadStore.getState().manuallyMarked.has(key)) return
  useSessionUnreadStore.setState(({ manuallyMarked }) => {
    const next = new Set(manuallyMarked)
    next.delete(key)
    return { manuallyMarked: next }
  })
}

export function isManuallyMarkedUnread(scope: string, threadId: string): boolean {
  return useSessionUnreadStore.getState().manuallyMarked.has(unreadKey(scope, threadId))
}

export function isSessionUnread(scope: string, threadId: string): boolean {
  return Boolean(threadId && useSessionUnreadStore.getState().saved.get(scope)?.has(threadId))
}

export function useSessionUnread(scope: string, threadId: string): boolean {
  return useSessionUnreadStore((state) => Boolean(threadId && state.saved.get(scope)?.has(threadId)))
}

export function useHasAnyUnread(scopes?: readonly string[]): boolean {
  return useSessionUnreadStore((state) => {
    if (!scopes) {
      for (const set of state.saved.values()) {
        if (set.size > 0) return true
      }
      return false
    }
    for (const scope of scopes) {
      if ((state.saved.get(scope)?.size ?? 0) > 0) return true
    }
    return false
  })
}

export function useRunnerUnreadSet(scope: string): ReadonlySet<string> {
  return useSessionUnreadStore((state) => state.saved.get(scope) ?? EMPTY_SET)
}

export function useAllUnreadMap(): Map<string, Set<string>> {
  return useSessionUnreadStore((state) => state.saved)
}

export function clearSessionUnreadStores(): void {
  useSessionUnreadStore.setState({ saved: new Map(), supported: new Set(), manuallyMarked: new Set() })
}

registerLogoutCleanup(clearSessionUnreadStores)
