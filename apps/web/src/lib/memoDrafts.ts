const dirtyMemoIds = new Set<string>()
let listenerAttached = false

function handleBeforeUnload(event: BeforeUnloadEvent): void {
  if (dirtyMemoIds.size === 0) return
  event.preventDefault()
  event.returnValue = ''
}

function syncUnloadListener(): void {
  if (typeof window === 'undefined') return
  if (dirtyMemoIds.size > 0 && !listenerAttached) {
    window.addEventListener('beforeunload', handleBeforeUnload)
    listenerAttached = true
  } else if (dirtyMemoIds.size === 0 && listenerAttached) {
    window.removeEventListener('beforeunload', handleBeforeUnload)
    listenerAttached = false
  }
}

export function setMemoDirtyState(id: string, dirty: boolean): void {
  if (!id) return
  if (dirty) dirtyMemoIds.add(id)
  else dirtyMemoIds.delete(id)
  syncUnloadListener()
}

export function clearAllMemoDirtyStates(): void {
  dirtyMemoIds.clear()
  syncUnloadListener()
}
