import { useEffect, useState } from 'react'
import { deriveMemoTitle, type MemoItem } from '@aiveos/protocol'
import { StickyNote } from 'lucide-react'
import { api } from '../../lib/api'
import { useMemoStore } from '../../lib/memos'
import { useWorkbenchStore } from '../../lib/workbench'
import { MemoEditor } from './MemoEditor'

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
  const cached = useMemoStore((s) => s.cache[memoId])
  const rememberMemos = useMemoStore((s) => s.rememberMemos)
  const updateMemoTabTitle = useWorkbenchStore((s) => s.updateMemoTabTitle)

  const [memo, setMemo] = useState<MemoItem | null>(cached ?? null)
  const [loading, setLoading] = useState(!cached)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (cached) setMemo(cached)
  }, [cached])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(!useMemoStore.getState().cache[memoId])
    setError(null)
    void api
      .memo(memoId, controller.signal)
      .then(({ memo: loaded }) => {
        if (controller.signal.aborted) return
        setMemo(loaded)
        rememberMemos([loaded])
        updateMemoTabTitle(memoId, deriveMemoTitle(loaded.content, loaded.title))
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message || '加载备忘录失败')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [memoId, rememberMemos, updateMemoTabTitle])

  if (loading && !memo) {
    return <div className="flex h-full items-center justify-center text-xs text-muted-foreground">正在加载备忘录…</div>
  }

  if (error || !memo) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-xs text-muted-foreground">
        <StickyNote className="size-6 opacity-50" strokeWidth={1.5} />
        <p>{error === 'memo_not_found' ? '该备忘录已被删除' : error || '备忘录不存在'}</p>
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
        updateMemoTabTitle(updated.id, deriveMemoTitle(updated.content, updated.title))
      }}
      onDeleted={() => onClose?.()}
      onNavigateTarget={onNavigateTarget}
    />
  )
}
