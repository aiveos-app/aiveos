import { Eye, GitFork, RefreshCw } from 'lucide-react'
import { Button } from '../ui/button'

export const DESKTOP_COMPOSER_FRAME = 'workbench-chat-composer w-full min-w-0 shrink-0 px-4 pb-4 pt-2 lg:px-6'

export interface ComposerReadOnlyConfig {
  message?: string
  forking: boolean
  error: string | null
  onRetry: () => void
  onFork: () => void
}

export function ComposerReadOnly({ readOnly, desktop }: { readOnly: ComposerReadOnlyConfig; desktop: boolean }) {
  if (desktop) {
    return (
      <div className={DESKTOP_COMPOSER_FRAME}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card px-3 py-2">
          <Eye aria-hidden="true" className="size-4 shrink-0 text-warning" />
          <div className="min-w-32 flex-1 text-xs text-muted-foreground">
            {readOnly.message ?? '此会话正由另一客户端使用。'}
            {readOnly.error && (
              <p role="alert" className="mt-1 text-destructive">
                {readOnly.error}
              </p>
            )}
          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
            <Button type="button" variant="ghost" size="xs" onClick={readOnly.onRetry} disabled={readOnly.forking}>
              <RefreshCw /> 重试连接
            </Button>
            <Button type="button" variant="secondary" size="xs" onClick={readOnly.onFork} disabled={readOnly.forking}>
              <GitFork /> {readOnly.forking ? '正在创建…' : '创建副本继续'}
            </Button>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="safe-bottom shrink-0 px-3 pt-1">
      <div className="rounded-2xl border border-border bg-card p-1.5">
        <div className="min-h-[38px] px-2 py-1.5 text-[16px] leading-relaxed text-muted-foreground">
          {readOnly.message ?? '会话正在电脑端使用，当前仅可查看'}
        </div>
        {readOnly.error && <div className="px-2 pb-1 text-[11px] text-destructive">{readOnly.error}</div>}
        <div className="flex items-center gap-1">
          <span className="tap -ml-1.5 rounded-full text-warning" aria-hidden="true">
            <Eye className="size-5" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">只读查看</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={readOnly.onRetry}
            disabled={readOnly.forking}
            className="tap shrink-0 rounded-full text-muted-foreground"
            aria-label="重新尝试打开会话"
            title="重新尝试打开会话"
          >
            <RefreshCw className="size-4.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={readOnly.onFork}
            disabled={readOnly.forking}
            className="tap shrink-0 rounded-full text-muted-foreground"
            aria-label="创建会话副本"
            title="创建副本继续"
          >
            <GitFork className="size-4.5" />
            {readOnly.forking ? '正在创建…' : '创建副本继续'}
          </Button>
        </div>
      </div>
    </div>
  )
}
