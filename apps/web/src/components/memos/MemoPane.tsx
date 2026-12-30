import { useEffect, useState } from 'react'
import { deriveMemoTitle, type MemoItem } from '@aiveos/protocol'
import { NotebookPen } from 'lucide-react'
import { formatMemoError, isMemoVaultLockedError, useMemoStore } from '../../lib/memos'
import { useWorkbenchStore } from '../../lib/workbench'
import { MemoEditor } from './MemoEditor'
import { MemoVaultLockView } from './MemoVaultLockView'

export default function MemoPane({
  memoId,
  runnerName,
  activeContext,
  onNavigateTarget,
  onClose,
}: {
  memoId: string
  runnerName?: (id?: string) => string | undefined
  activeContext?: { runnerId?: string; cwd?: string; threadId?: string }
  onNavigateTarget?: (item: MemoItem) => void
  onClose?: () => void
}) {
  const resolvedId = useMemoStore((s) => s.idAliases[memoId] ?? memoId)
  const cached = useMemoStore((s) => s.cache[resolvedId])
  const indexLoaded = useMemoStore((s) => s.indexLoaded)
  const vaultLocked = useMemoStore((s) => s.vault.locked)
  const loadIndex = useMemoStore((s) => s.loadIndex)
  const loadMemo = useMemoStore((s) => s.loadMemo)
  const updateMemoTabTitle = useWorkbenchStore((s) => s.updateMemoTabTitle)

  const [memo, setMemo] = useState<MemoItem | null>(cached ?? null)
  const [loading, setLoading] = useState(!cached)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!indexLoaded) void loadIndex()
  }, [indexLoaded, loadIndex])

  useEffect(() => {
    if (vaultLocked) {
      setMemo(null)
      return
    }
    if (cached) setMemo(cached)
  }, [cached, vaultLocked])

  useEffect(() => {
    if (!indexLoaded || vaultLocked) return
    const controller = new AbortController()
    setLoading(!useMemoStore.getState().cache[resolvedId])
    setError(null)
    void loadMemo(resolvedId, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return
        setMemo(loaded)
        updateMemoTabTitle(memoId, deriveMemoTitle(loaded.content, loaded.title))
      })
      .catch((err: Error) => {
        if (controller.signal.aborted || isMemoVaultLockedError(err)) return
        setError(formatMemoError(err, '加载备忘录失败'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [memoId, resolvedId, indexLoaded, vaultLocked, loadMemo, updateMemoTabTitle])

  if (!indexLoaded) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">正在检查保险库状态…</div>
    )
  }

  if (vaultLocked) {
    return <MemoVaultLockView />
  }

  if (loading && !memo) {
    return <div className="flex h-full items-center justify-center text-xs text-muted-foreground">正在加载备忘录…</div>
  }

  if (error || !memo) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-xs text-muted-foreground">
        <NotebookPen className="size-6 opacity-50" strokeWidth={1.5} />
        <p>{error || '备忘录不存在'}</p>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="mt-1 rounded-md border border-border bg-secondary px-3 py-1 text-xs text-foreground hover:bg-raised"
          >
            关闭标签页
          </button>
        )}
      </div>
    )
  }

  return (
    <MemoEditor
      memo={memo}
      runnerName={runnerName}
      activeContext={activeContext}
      allowSplitMode
      autoFocus={!memo.content && !memo.title}
      onSaved={(updated) => {
        setMemo(updated)
        updateMemoTabTitle(memoId, deriveMemoTitle(updated.content, updated.title))
      }}
      onDeleted={() => onClose?.()}
      onNavigateTarget={onNavigateTarget}
    />
  )
}
