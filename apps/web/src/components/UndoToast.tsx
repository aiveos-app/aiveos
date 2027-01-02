import { RotateCcw, X } from 'lucide-react'
import { useEffect } from 'react'

export interface UndoToastItem {
  id: number
  message: string
  actionLabel?: string
  onUndo: () => void | Promise<void>
}

const DEFAULT_DURATION_MS = 5000

export default function UndoToast({
  toast,
  onDismiss,
  durationMs = DEFAULT_DURATION_MS,
}: {
  toast: UndoToastItem | null
  onDismiss: () => void
  durationMs?: number
}) {
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(onDismiss, durationMs)
    return () => window.clearTimeout(timer)
  }, [toast, durationMs, onDismiss])

  if (!toast) return null

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute inset-x-4 bottom-4 z-30 flex justify-center animate-in fade-in slide-in-from-bottom-2 duration-200"
    >
      <div className="pointer-events-auto flex w-full max-w-sm items-center gap-2 rounded-2xl border border-white/12 bg-card/95 py-2 pr-2 pl-3.5 text-[13px] text-foreground shadow-[0_12px_32px_rgba(0,0,0,0.6)] backdrop-blur-xl">
        <span className="min-w-0 flex-1 truncate text-foreground/95">{toast.message}</span>
        <button
          type="button"
          onClick={() => {
            void toast.onUndo()
            onDismiss()
          }}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-xl bg-secondary px-2.5 text-[12px] font-semibold text-foreground transition-colors active:bg-raised"
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
          {toast.actionLabel ?? '撤销'}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭提示"
          className="grid size-8 shrink-0 place-items-center rounded-xl text-muted-foreground active:bg-secondary active:text-foreground"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
