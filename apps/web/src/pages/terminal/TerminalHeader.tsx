import { FolderOpen, Keyboard, RotateCcw } from 'lucide-react'
import RunnerSelector from '../../components/RunnerSelector'
import ToolbarRow from '../../components/ToolbarRow'
import { Button } from '../../components/ui/button'
import { openMobilePreview, previewAddress, previewTarget } from '../../lib/preview'
import type { TerminalStatus } from './constants'

export interface TerminalHeaderProps {
  embedded: boolean
  visible: boolean
  status: TerminalStatus
  error: string | null
  notice: string | null
  shell: string
  workspaceLoaded: boolean
  requestedCwd: string
  moreKeys: boolean
  inputAllowed: boolean
  preview?: string
  runnerId: string
  reportedCwd: string
  onPickDirectory: () => void
  onToggleMoreKeys: () => void
  onRestartClick: () => void
  onReopen: () => void
  onOpenPreviewTab: (target: string) => void
  onDismissPreview: () => void
}

export function TerminalHeader({
  embedded,
  visible,
  status,
  error,
  notice,
  shell,
  workspaceLoaded,
  requestedCwd,
  moreKeys,
  inputAllowed,
  preview,
  runnerId,
  reportedCwd,
  onPickDirectory,
  onToggleMoreKeys,
  onRestartClick,
  onReopen,
  onOpenPreviewTab,
  onDismissPreview,
}: TerminalHeaderProps) {
  return (
    <>
      {!embedded && (
        <header className="safe-top shrink-0 border-b border-border/75 bg-background/92 backdrop-blur-2xl">
          <ToolbarRow>
            <div className="ml-2 flex min-w-0 flex-1 items-center gap-2">
              <h1 className="shrink-0 text-[21px] leading-7 font-semibold tracking-tight">终端</h1>
              <span
                role="status"
                title={error ?? notice ?? shell ?? '正在启动 shell…'}
                className="inline-flex h-6.5 max-w-[130px] min-w-0 items-center gap-1.5 rounded-full border border-white/8 bg-white/[0.04] px-2 font-mono text-[11px] text-muted-foreground"
              >
                <span
                  aria-hidden="true"
                  className={`size-1.5 shrink-0 rounded-full ${
                    status === 'open'
                      ? 'bg-success'
                      : status === 'connecting'
                        ? 'bg-warning motion-safe:animate-pulse'
                        : 'bg-muted-foreground'
                  }`}
                />
                <span className="truncate">
                  {status === 'connecting'
                    ? '连接中…'
                    : status === 'error'
                      ? '连接失败'
                      : status === 'exited'
                        ? '已退出'
                        : (notice ?? shell?.split(/[\\/]/).pop() ?? '已连接')}
                </span>
              </span>
            </div>
            <div className="ml-auto flex shrink-0 items-center">
              {visible && <RunnerSelector compact />}
              <button
                type="button"
                onClick={onPickDirectory}
                disabled={!workspaceLoaded}
                title="选择终端目录"
                aria-label="选择终端目录"
                className="tap size-10 shrink-0 rounded-xl text-muted-foreground transition-colors hover:text-foreground active:bg-secondary/70"
              >
                <FolderOpen className="size-[19px]" strokeWidth={1.8} />
              </button>
              <button
                type="button"
                onClick={onToggleMoreKeys}
                aria-label="更多终端按键"
                aria-expanded={moreKeys}
                title="更多终端按键"
                className="tap size-10 shrink-0 rounded-xl text-muted-foreground transition-colors hover:text-foreground active:bg-secondary/70"
              >
                {moreKeys ? (
                  <span className="grid size-8 place-items-center rounded-full bg-secondary text-foreground">
                    <Keyboard aria-hidden="true" className="size-4" strokeWidth={1.9} />
                  </span>
                ) : (
                  <Keyboard aria-hidden="true" className="size-[19px]" strokeWidth={1.8} />
                )}
              </button>
              <button
                type="button"
                onClick={onRestartClick}
                disabled={!inputAllowed || status === 'connecting'}
                aria-label={status === 'open' ? '重开终端' : '重连终端'}
                title={status === 'open' ? '重开终端' : '重连终端'}
                className="tap size-10 shrink-0 rounded-xl text-muted-foreground transition-colors hover:text-foreground active:bg-secondary/70"
              >
                <RotateCcw aria-hidden="true" className="size-[18px]" strokeWidth={1.8} />
              </button>
            </div>
          </ToolbarRow>
        </header>
      )}

      {embedded && status === 'connecting' && (
        <div role="status" className="shrink-0 border-b border-border px-3 py-2 text-xs text-muted-foreground">
          {workspaceLoaded && !requestedCwd ? '当前 Runner 没有可用的工作目录' : '正在连接终端…'}
        </div>
      )}
      {(status === 'error' || status === 'exited') && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-3 border-b border-border bg-card px-3 py-2 text-xs text-muted-foreground"
        >
          <span className="min-w-0 flex-1 break-words">{error ?? '终端进程已退出'}</span>
          <Button type="button" size="sm" variant="secondary" disabled={!inputAllowed} onClick={onReopen}>
            重连
          </Button>
        </div>
      )}
      {preview && (
        <div className="flex items-center gap-2 border-b border-border px-3 text-xs">
          <span className="min-w-0 flex-1 truncate font-mono">{preview}</span>
          <button
            type="button"
            className="min-h-11 shrink-0 text-primary md:min-h-8"
            onClick={() => {
              const parsed = previewTarget(preview)
              if (!parsed) return
              const target = previewAddress(parsed) + parsed.path
              if (embedded) onOpenPreviewTab(target)
              else openMobilePreview(runnerId, target, { cwd: reportedCwd })
            }}
          >
            在执行机预览
          </button>
          <button type="button" aria-label="忽略预览" className="size-11 md:size-8" onClick={onDismissPreview}>
            ×
          </button>
        </div>
      )}
    </>
  )
}
