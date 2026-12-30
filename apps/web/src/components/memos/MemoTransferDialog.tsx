import { useLayoutEffect, useRef, useState } from 'react'
import { type MemoFileRequest, type MemoImportProgress, transferMemoFile } from '../../lib/memoBackupIO'
import { formatMemoError, isMemoVaultLockedError, useMemoStore } from '../../lib/memos'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { useMemoDialogEscape } from './useMemoDialogEscape'

export function MemoTransferDialog({
  request,
  onClose,
  onDone,
}: {
  request: MemoFileRequest
  onClose: () => void
  onDone?: (notice: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const content = useMemoDialogEscape(busy, onClose)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<MemoImportProgress>()
  const importing = request.kind === 'import'

  useLayoutEffect(() => () => pending.current?.abort(), [])

  async function submit() {
    const field = input.current
    if (!field || pending.current) return
    if (!field.value.trim()) {
      setError('请输入备忘录保险库口令')
      field.focus()
      return
    }
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const task = transferMemoFile(request, field.value, controller.signal, setProgress)
      field.value = ''
      const notice = await task
      if (controller.signal.aborted) return
      onDone?.(notice)
      onClose()
    } catch (err) {
      if (controller.signal.aborted) return
      if (isMemoVaultLockedError(err)) {
        useMemoStore.getState().markVaultLocked()
        onClose()
        return
      }
      setProgress(undefined)
      setBusy(false)
      setError(formatMemoError(err, importing ? '导入失败，请检查备份文件格式' : '导出失败'))
      field.focus()
    } finally {
      pending.current = null
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent
        ref={content}
        size="sm"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          input.current?.focus()
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{importing ? '从备份导入' : '导出全部备忘录'}</AlertDialogTitle>
          <AlertDialogDescription className="min-w-0">
            {importing ? (
              <span className="mb-2 block truncate">{request.file.name}</span>
            ) : (
              <span className="mb-2 block">导出文件为明文，请妥善保管。</span>
            )}
            请输入备忘录保险库口令，仅用于本次{importing ? '导入' : '导出'}。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <form
          autoComplete="off"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Input
            ref={input}
            aria-label="备忘录保险库口令"
            type="password"
            placeholder="保险库口令"
            autoComplete="off"
            readOnly={busy}
            aria-invalid={Boolean(error)}
          />
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          {progress && (
            <div role="status" className="space-y-1 text-xs text-muted-foreground">
              已处理 {progress.processed} 条，新增 {progress.imported} 条，跳过 {progress.skipped} 条
              <progress className="block h-1.5 w-full" max={100} value={progress.percent} />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={busy}>
              取消
            </AlertDialogCancel>
            <Button type="submit" disabled={busy}>
              {busy ? '处理中…' : importing ? '验证并导入' : '验证并导出'}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
