import type { ApprovalRequest, ConversationOperationSummary } from '@aiveos/protocol'
import ApprovalSheet from '../../components/ApprovalSheet'
import ConversationQueue, { type QueueAction } from '../../components/ConversationQueue'
import { Button } from '../../components/ui/button'
import type { SendNotice } from './types'

export interface ChatFooterBannersProps {
  visible: boolean
  compact: boolean
  touchLayout: boolean
  readOnly: boolean
  showRetryLast: boolean
  retrying: boolean
  sendStatus?: string
  sendNotice: SendNotice | null
  paneApprovals: ApprovalRequest[]
  operations: ConversationOperationSummary[]
  inlineDispatchHiddenIds?: Set<string>
  queueBusy: boolean
  canSteerOperation?: (operation: ConversationOperationSummary) => boolean
  switchNotice?: string
  permissionNotice?: string
  needsPermission: boolean
  onRetryLastPrompt: () => void
  onQueueAction: (id: string, action: QueueAction) => void
  onRestoreModelSelection: () => void
}

export function ChatFooterBanners({
  visible,
  compact,
  touchLayout,
  readOnly,
  showRetryLast,
  retrying,
  sendStatus,
  sendNotice,
  paneApprovals,
  operations,
  inlineDispatchHiddenIds,
  queueBusy,
  canSteerOperation,
  switchNotice,
  permissionNotice,
  needsPermission,
  onRetryLastPrompt,
  onQueueAction,
  onRestoreModelSelection,
}: ChatFooterBannersProps) {
  return (
    <>
      {showRetryLast && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-4 py-2">
          <span className="text-xs text-muted-foreground">重新提交上一条指令</span>
          <Button
            variant="outline"
            className={compact ? 'h-7 shrink-0 text-xs' : 'min-h-11 shrink-0'}
            disabled={retrying || Boolean(sendStatus)}
            onClick={onRetryLastPrompt}
          >
            {retrying ? '正在提交…' : '重试上一条'}
          </Button>
        </div>
      )}
      {sendNotice && (
        <div
          role={sendNotice.kind === 'unconfirmed' ? 'status' : 'alert'}
          className={`shrink-0 px-3 py-1.5 text-center text-[11px] ${sendNotice.kind === 'unconfirmed' ? 'bg-warning/10 text-warning' : 'bg-destructive/15 text-destructive'}`}
        >
          {sendNotice.message}
        </div>
      )}
      {visible && paneApprovals.length > 0 && (
        <div className="workbench-chat-scroll scroll-y max-h-[35%] w-full min-w-0 shrink-0 space-y-2 px-4 pt-2 lg:px-6">
          {paneApprovals.map((approval) => (
            <ApprovalSheet key={approval.requestId} approval={approval} inline touchLayout={touchLayout} />
          ))}
        </div>
      )}
      {!readOnly && (
        <ConversationQueue
          operations={operations}
          hiddenIds={inlineDispatchHiddenIds}
          busy={queueBusy}
          canSteerOperation={canSteerOperation}
          onAction={onQueueAction}
        />
      )}
      {(switchNotice || permissionNotice) && (
        <div className="flex shrink-0 items-center gap-2 px-4 py-1 text-xs text-muted-foreground lg:px-6">
          <span role="status" className={switchNotice && !needsPermission ? 'min-w-0 text-success' : 'min-w-0'}>
            {[switchNotice, permissionNotice].filter(Boolean).join(' · ')}
          </span>
          {switchNotice && (
            <button
              type="button"
              className="shrink-0 rounded-sm px-1 py-0.5 underline underline-offset-2 hover:text-foreground"
              onClick={onRestoreModelSelection}
              aria-label="撤销模型切换"
            >
              撤销
            </button>
          )}
        </div>
      )}
    </>
  )
}
