import type { MemoItem, UpdateMemoRequest } from '@aiveos/protocol'
import { extractMemoConflict } from './memoStoreHelpers'
import { memoSessionSignal } from './memoSession'

type Draft = { title: string; content: string }
const saves = new Map<string, Promise<void>>()

// A tab can unmount and reopen while its last save and queued edits are still in flight.
export function pendingMemoSave(id: string) {
  return saves.get(id)
}

export async function trackMemoSave(id: string, task: Promise<void>) {
  saves.set(id, task)
  try {
    await task
  } finally {
    if (saves.get(id) === task) saves.delete(id)
  }
}

export async function saveMemoDraft(
  update: (id: string, patch: UpdateMemoRequest) => Promise<MemoItem>,
  id: string,
  base: Draft & { version: number },
  draft: Draft,
  confirmedVersion?: number,
) {
  const session = memoSessionSignal()
  const write = (expectedVersion: number) =>
    update(id, { title: draft.title.trim() || null, content: draft.content, expectedVersion })
  try {
    return await write(confirmedVersion ?? base.version)
  } catch (err) {
    session.throwIfAborted()
    const remote = extractMemoConflict(err)
    // A pin or target change increments the version without changing the editable text.
    // Retry once, only when both original fields are intact. Never advance an explicit overwrite.
    if (
      !remote ||
      remote.id !== id ||
      confirmedVersion !== undefined ||
      remote.version <= base.version ||
      (remote.title ?? '') !== base.title.trim() ||
      remote.content !== base.content
    ) {
      throw err
    }
    return write(remote.version)
  }
}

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
  saves.clear()
  dirtyMemoIds.clear()
  syncUnloadListener()
}
