import type { SessionSummary } from '@aiveos/protocol'
import { type Dispatch, type SetStateAction, useCallback, useRef, useState } from 'react'
import type { UndoToastItem } from '../../components/UndoToast'
import { ApiError, useRunnerApi } from '../../lib/api'
import { clearSessionLists } from '../../lib/sessionLists'

export interface SessionActionSheetState {
  session: SessionSummary
  initialMode?: 'menu' | 'rename' | 'confirmDelete'
}

export function useSessionActionsController({
  runnerId,
  showArchived,
  setSessions,
  setError,
  invalidateSessionLists,
  refresh,
}: {
  runnerId: string | undefined
  showArchived: boolean
  setSessions: Dispatch<SetStateAction<SessionSummary[]>>
  setError: Dispatch<SetStateAction<string | null>>
  invalidateSessionLists: () => void
  refresh: () => Promise<void>
}) {
  const api = useRunnerApi()
  const [actionsState, setActionsState] = useState<SessionActionSheetState | null>(null)
  const [undoToast, setUndoToast] = useState<UndoToastItem | null>(null)
  const toastSeqRef = useRef(0)

  const dismissUndoToast = useCallback(() => setUndoToast(null), [])
  const closeActions = useCallback(() => setActionsState(null), [])
  const openActions = useCallback((session: SessionSummary) => {
    setActionsState({ session, initialMode: 'menu' })
  }, [])
  const openDeleteConfirm = useCallback((session: SessionSummary) => {
    setActionsState({ session, initialMode: 'confirmDelete' })
  }, [])

  const pushArchiveUndoToast = useCallback(
    (session: SessionSummary, nextArchived: boolean) => {
      const label = session.title || '未命名会话'
      toastSeqRef.current += 1
      setUndoToast({
        id: toastSeqRef.current,
        message: nextArchived ? `已归档「${label}」` : `已恢复「${label}」`,
        onUndo: async () => {
          invalidateSessionLists()
          try {
            await api.archiveSession(session.id, !nextArchived)
            clearSessionLists(runnerId)
            setSessions((prev) => {
              const restored = { ...session, archived: !nextArchived }
              if (showArchived) {
                return prev.some((s) => s.id === session.id)
                  ? prev.map((s) => (s.id === session.id ? restored : s))
                  : [restored, ...prev]
              }
              return nextArchived
                ? [restored, ...prev.filter((s) => s.id !== session.id)]
                : prev.filter((s) => s.id !== session.id)
            })
          } catch (err) {
            setError((err as Error).message)
            void refresh()
          }
        },
      })
    },
    [api, invalidateSessionLists, refresh, runnerId, setError, setSessions, showArchived],
  )

  const handleRename = useCallback(
    async (session: SessionSummary, name: string) => {
      setActionsState(null)
      invalidateSessionLists()
      setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, title: name } : s)))
      try {
        await api.renameSession(session.id, name)
        clearSessionLists(runnerId)
      } catch (err) {
        setError((err as Error).message)
        void refresh()
      }
    },
    [api, invalidateSessionLists, refresh, runnerId, setError, setSessions],
  )

  const handleArchivedFromSheet = useCallback(
    (session: SessionSummary, nextArchived: boolean) => {
      invalidateSessionLists()
      setActionsState(null)
      setSessions((prev) =>
        showArchived
          ? prev.map((s) => (s.id === session.id ? { ...s, archived: nextArchived } : s))
          : prev.filter((s) => s.id !== session.id),
      )
      pushArchiveUndoToast(session, nextArchived)
    },
    [invalidateSessionLists, pushArchiveUndoToast, setSessions, showArchived],
  )

  const handleQuickArchive = useCallback(
    async (session: SessionSummary) => {
      const nextArchived = !(session.archived === true)
      invalidateSessionLists()
      setSessions((prev) =>
        showArchived
          ? prev.map((s) => (s.id === session.id ? { ...s, archived: nextArchived } : s))
          : prev.filter((s) => s.id !== session.id),
      )
      try {
        await api.archiveSession(session.id, nextArchived)
        clearSessionLists(runnerId)
        pushArchiveUndoToast(session, nextArchived)
      } catch (err) {
        setError((err as Error).message)
        void refresh()
      }
    },
    [api, invalidateSessionLists, pushArchiveUndoToast, refresh, runnerId, setError, setSessions, showArchived],
  )

  const handlePinnedFromSheet = useCallback(
    (session: SessionSummary, pinned: boolean) => {
      invalidateSessionLists()
      setActionsState(null)
      setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, pinned } : s)))
    },
    [invalidateSessionLists, setSessions],
  )

  const handleQuickPin = useCallback(
    async (session: SessionSummary) => {
      const nextPinned = !(session.pinned === true)
      invalidateSessionLists()
      setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, pinned: nextPinned } : s)))
      try {
        await api.pinSession(session.id, nextPinned)
        clearSessionLists(runnerId)
      } catch (err) {
        setError((err as Error).message)
        void refresh()
      }
    },
    [api, invalidateSessionLists, refresh, runnerId, setError, setSessions],
  )

  const handleDelete = useCallback(
    async (session: SessionSummary) => {
      setActionsState(null)
      invalidateSessionLists()
      setSessions((prev) => prev.filter((s) => s.id !== session.id))
      try {
        await api.deleteSession(session.id)
        clearSessionLists(runnerId)
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          clearSessionLists(runnerId)
          return
        }
        setError((err as Error).message)
        void refresh()
      }
    },
    [api, invalidateSessionLists, refresh, runnerId, setError, setSessions],
  )

  return {
    actionsState,
    undoToast,
    dismissUndoToast,
    closeActions,
    openActions,
    openDeleteConfirm,
    handleRename,
    handleArchivedFromSheet,
    handleQuickArchive,
    handlePinnedFromSheet,
    handleQuickPin,
    handleDelete,
  }
}
