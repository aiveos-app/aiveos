import { useLayoutEffect, useRef, useState } from 'react'
import { isLocalMemoId } from '../../lib/memoOutbox'
import { formatMemoError, useMemoStore } from '../../lib/memos'
import { useWorkbenchStoreApi } from '../../lib/workbench'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog'

export type MemoDeletion = { kind: 'delete' | 'purge'; id: string; title: string } | { kind: 'empty' }

export function MemoDeleteDialog({
  request,
  onClose,
  onDeleted,
}: {
  request: MemoDeletion
  onClose: () => void
  onDeleted?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const workbench = useWorkbenchStoreApi()
  const content = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string>()
  const empty = request.kind === 'empty'
  const permanent = request.kind !== 'delete'
  const localOnly = useMemoStore((s) => request.kind === 'delete' && isLocalMemoId(s.resolveMemoId(request.id)))

  // Focus can enter the confirmation before Radix transfers Escape from the parent sheet.
  useLayoutEffect(() => {
    function cancel(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Node)) return
      if (!content.current?.contains(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      if (!busy) onClose()
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [busy, onClose])

  const confirm = async () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      const store = useMemoStore.getState()
      if (empty) await store.emptyTrash()
      else await store.deleteMemo(request.id, permanent)
    } catch (err) {
      setError(formatMemoError(err, '删除失败，请重试'))
      setBusy(false)
      return
    }
    if (!empty) {
      const { resolveMemoId } = useMemoStore.getState()
      const deletedId = resolveMemoId(request.id)
      const { tabs, closeTabs } = workbench.getState()
      // Tabs opened offline can still have the temporary ID after sync.
      closeTabs(
        tabs.filter((tab) => tab.kind === 'memo' && resolveMemoId(tab.memoId) === deletedId).map((tab) => tab.id),
      )
    }
    onClose()
    onDeleted?.()
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent ref={content} size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {empty ? '清空回收站？' : permanent ? '彻底删除备忘录？' : '删除备忘录？'}
          </AlertDialogTitle>
          <AlertDialogDescription className="min-w-0">
            {!empty && <span className="mb-2 line-clamp-2 break-all font-medium text-foreground">{request.title}</span>}
            {empty
              ? '回收站中的全部备忘录将被永久删除，无法恢复。'
              : permanent
                ? '此备忘录将被永久删除，无法恢复。'
                : localOnly
                  ? '此备忘录尚未同步，删除后无法恢复。'
                  : '删除后可在 30 天内从回收站恢复。'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(event) => {
              event.preventDefault()
              void confirm()
            }}
          >
            {busy ? '处理中…' : empty ? '确认清空' : permanent ? '彻底删除' : '确认删除'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
