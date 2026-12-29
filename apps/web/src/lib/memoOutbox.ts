import type { CreateMemoRequest, UpdateMemoRequest } from '@aiveos/protocol'
import { ApiError } from './apiClient/http'

export type MemoOutboxOp =
  | {
      opId: string
      kind: 'create'
      localId: string
      body: CreateMemoRequest
      createdAt: number
    }
  | {
      opId: string
      kind: 'update'
      memoId: string
      patch: UpdateMemoRequest
      updatedAt: number
    }
  | {
      opId: string
      kind: 'delete'
      memoId: string
      permanent?: boolean
      createdAt: number
    }

export function isLocalMemoId(id: string): boolean {
  return id.startsWith('local_memo_')
}

export function createLocalMemoId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  return `local_memo_${rand}`
}

export function isNetworkLikeError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  if (err instanceof ApiError) {
    return err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504
  }
  if (err instanceof TypeError) return true
  if (err instanceof Error && /network|fetch|offline|timeout/i.test(err.message)) return true
  return false
}

/**
 * Coalesces sequential offline edits so typing 50 times offline becomes a single
 * PATCH, and deleting an unsynced local memo cancels its queued CREATE cleanly.
 */
export function coalesceOutboxOp(existing: MemoOutboxOp[], incoming: MemoOutboxOp): MemoOutboxOp[] {
  const next = [...existing]

  if (incoming.kind === 'update') {
    const createIdx = next.findIndex((op) => op.kind === 'create' && op.localId === incoming.memoId)
    if (createIdx >= 0) {
      const createOp = next[createIdx]
      if (createOp.kind === 'create') {
        const mergedTitle =
          incoming.patch.title === null
            ? undefined
            : incoming.patch.title !== undefined
              ? incoming.patch.title
              : createOp.body.title
        next[createIdx] = {
          ...createOp,
          body: {
            ...createOp.body,
            ...(incoming.patch.target !== undefined ? { target: incoming.patch.target } : {}),
            ...(incoming.patch.targetSnapshot !== undefined ? { targetSnapshot: incoming.patch.targetSnapshot } : {}),
            title: mergedTitle,
            ...(incoming.patch.content !== undefined ? { content: incoming.patch.content } : {}),
            ...(incoming.patch.pinned !== undefined ? { pinned: incoming.patch.pinned } : {}),
            ...(incoming.patch.done !== undefined ? { done: incoming.patch.done } : {}),
          },
        }
        return next
      }
    }

    const updateIdx = next.findIndex((op) => op.kind === 'update' && op.memoId === incoming.memoId)
    if (updateIdx >= 0) {
      const prev = next[updateIdx]
      if (prev.kind === 'update') {
        next[updateIdx] = {
          ...prev,
          updatedAt: incoming.updatedAt,
          patch: {
            ...prev.patch,
            ...incoming.patch,
            // Preserve the earliest expectedVersion so real remote conflicts are still detected
            expectedVersion: prev.patch.expectedVersion ?? incoming.patch.expectedVersion,
          },
        }
        return next
      }
    }
    next.push(incoming)
    return next
  }

  if (incoming.kind === 'delete') {
    const createIdx = next.findIndex((op) => op.kind === 'create' && op.localId === incoming.memoId)
    if (createIdx >= 0) {
      next.splice(createIdx, 1)
      return next
    }
    const filtered = next.filter(
      (op) =>
        !(op.kind === 'update' && op.memoId === incoming.memoId) &&
        !(op.kind === 'delete' && op.memoId === incoming.memoId),
    )
    filtered.push(incoming)
    return filtered
  }

  next.push(incoming)
  return next
}
