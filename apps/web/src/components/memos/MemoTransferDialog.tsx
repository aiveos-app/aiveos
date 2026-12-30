import { useLayoutEffect, useRef, useState } from 'react'
import { type MemoFileRequest, type MemoTransferProgress, transferMemoFile } from '../../lib/memoBackupIO'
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
  const backupInput = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<MemoTransferProgress>()
  const importing = request.kind === 'import'
  const writing = importing && busy && progress?.imported !== undefined
  const content = useMemoDialogEscape(writing, onClose)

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
      const task = transferMemoFile(request, field.value, controller.signal, setProgress, backupInput.current?.value)
      field.value = ''
      if (backupInput.current) backupInput.current.value = ''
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
    <AlertDialog open onOpenChange={(open) => !open && !writing && onClose()}>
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
              <>
                <span className="mb-2 block truncate">{request.file.name}</span>
                请输入当前保险库口令。若导出时的口令不同，请同时填写备份口令。
              </>
            ) : (
              <>使用当前保险库口令加密 ZIP。以后即使修改了口令，解压此文件仍需使用导出时的口令。</>
            )}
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
            placeholder="当前保险库口令"
            autoComplete="off"
            readOnly={busy}
            aria-invalid={Boolean(error)}
          />
          {importing && (
            <Input
              ref={backupInput}
              aria-label="备份口令"
              type="password"
              placeholder="备份口令（不同时填写）"
              autoComplete="off"
              readOnly={busy}
            />
          )}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          {progress && (
            <div role="status" className="space-y-1 text-xs text-muted-foreground">
              {progress.imported === undefined
                ? `${importing ? '正在校验' : '正在打包'} ${progress.processed} / ${progress.total} 条`
                : `已导入 ${progress.imported} 条，跳过 ${progress.skipped} 条`}
              <progress className="block h-1.5 w-full" max={progress.total || 1} value={progress.processed} />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={writing}>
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
