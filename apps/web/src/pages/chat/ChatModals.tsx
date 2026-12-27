import type { ApprovalRequest } from '@aiveos/protocol'
import ChatOverlays from '../../components/ChatOverlays'
import Sheet from '../../components/Sheet'
import { Button } from '../../components/ui/button'
import type { ExportMode } from '../../lib/exportMarkdown'
import type { FileRef } from '../../lib/fileLink'
import type { ExportChoice } from './types'

export interface ChatModalsProps {
  visible: boolean
  embedded: boolean
  compact: boolean
  readOnly: boolean
  openFile: FileRef | null
  onCloseFile: () => void
  onOpenFile: (ref: FileRef) => void
  approvals: ApprovalRequest[]
  showDiff: boolean
  diff: string
  onCloseDiff: () => void
  forkTurnId?: string
  forking: boolean
  forkError: string | null
  onCloseTurnFork: () => void
  onConfirmTurnFork: (turnId: string) => void
  exportChoice: ExportChoice | null
  onCloseExport: () => void
  onRunExport: (mode: ExportMode) => void
}

export function ChatModals({
  visible,
  embedded,
  compact,
  readOnly,
  openFile,
  onCloseFile,
  onOpenFile,
  approvals,
  showDiff,
  diff,
  onCloseDiff,
  forkTurnId,
  forking,
  forkError,
  onCloseTurnFork,
  onConfirmTurnFork,
  exportChoice,
  onCloseExport,
  onRunExport,
}: ChatModalsProps) {
  if (!visible) return null

  return (
    <>
      <ChatOverlays
        openFile={openFile}
        onCloseFile={onCloseFile}
        onOpenFile={onOpenFile}
        readOnly={readOnly}
        approvals={embedded ? [] : approvals}
        desktop={compact}
        showDiff={showDiff}
        diff={diff}
        onCloseDiff={onCloseDiff}
      />

      {forkTurnId && (
        <Sheet title="创建会话分支" closeLabel="关闭" onClose={onCloseTurnFork} dismissable={!forking}>
          <div className="space-y-3 px-4 pt-2 pb-4">
            <p className="text-sm text-muted-foreground">新会话会保留选中的这一轮及之前的对话。</p>
            {forkError && (
              <p role="alert" className="text-xs text-destructive">
                创建分支失败：{forkError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onCloseTurnFork} disabled={forking} className="tap">
                取消
              </Button>
              <Button type="button" onClick={() => onConfirmTurnFork(forkTurnId)} disabled={forking} className="tap">
                {forking ? '正在创建分支…' : '确认创建'}
              </Button>
            </div>
          </div>
        </Sheet>
      )}

      {exportChoice && (
        <Sheet title="导出 Markdown" onClose={onCloseExport}>
          <div className="space-y-2 px-4 pt-2 pb-4">
            <p className="px-0.5 text-[12px] text-muted-foreground">
              {exportChoice.kind === 'session' ? '整个会话' : `本轮：${exportChoice.label}`}
            </p>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onRunExport('conversation')}
              className={compact ? 'h-8 w-full justify-start text-sm' : 'tap h-auto w-full py-3.5 text-[15px]'}
            >
              仅对话内容
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => onRunExport('full')}
              className={compact ? 'h-8 w-full justify-start text-sm' : 'tap h-auto w-full py-3.5 text-[15px]'}
            >
              完整记录（含思考、工具调用等）
            </Button>
            {!compact && (
              <Button
                type="button"
                variant="ghost"
                onClick={onCloseExport}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                取消
              </Button>
            )}
          </div>
        </Sheet>
      )}
    </>
  )
}
