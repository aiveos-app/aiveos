import type { ConversationOperationSummary } from '@aiveos/protocol'
import { conversationTargetLabel } from '../lib/conversation'
import ProviderIcon from './ProviderIcon'
import { Button } from './ui/button'

export type QueueAction = 'cancel' | 'steer' | 'retry' | 'check' | 'discard'

const labels: Record<ConversationOperationSummary['status'], string> = {
  queued: '排队中 · 空闲后发送',
  dispatching: '正在启动',
  accepted: '执行中',
  completed: '已完成',
  failed: '发送失败',
  uncertain: '发送待确认',
  cancelled: '已取消',
}

export default function ConversationQueue({
  operations,
  hiddenIds,
  busy,
  canSteerOperation,
  onAction,
}: {
  operations: ConversationOperationSummary[]
  hiddenIds?: ReadonlySet<string>
  busy: boolean
  canSteerOperation?: (operation: ConversationOperationSummary) => boolean
  onAction: (operationId: string, action: QueueAction) => void
}) {
  const visible = operations.filter(
    ({ id, status }) =>
      !hiddenIds?.has(id) &&
      (status === 'queued' || status === 'dispatching' || status === 'failed' || status === 'uncertain'),
  )
  if (!visible.length) return null
  return (
    <ul aria-label="发送队列" className="scroll-y max-h-40 shrink-0 space-y-1 border-t border-border px-4 py-2">
      {visible.map((operation) => (
        <li key={operation.id} className="flex min-w-0 items-center gap-2 text-xs">
          <ProviderIcon provider={operation.target.provider} />
          <div className="min-w-0 flex-1">
            <div role="status" className="flex items-center gap-2">
              <span className="truncate">{conversationTargetLabel(operation.target)}</span>
              <span className="shrink-0 text-muted-foreground">
                {operation.status === 'dispatching' && operation.submitted ? '等待回复' : labels[operation.status]}
              </span>
            </div>
            {operation.preview && (
              <p className="truncate text-muted-foreground" title={operation.preview}>
                {operation.preview}
              </p>
            )}
            {operation.error && <div className="break-words text-muted-foreground">{operation.error}</div>}
          </div>
          {operation.status === 'failed' && operation.retryable && (
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => onAction(operation.id, 'retry')}>
              重试
            </Button>
          )}
          {operation.status === 'queued' && canSteerOperation?.(operation) && (
            <Button
              size="xs"
              variant="secondary"
              disabled={busy}
              title="立即发送以引导当前任务"
              onClick={() => onAction(operation.id, 'steer')}
            >
              引导
            </Button>
          )}
          {(operation.status === 'queued' || operation.status === 'failed') && (
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => onAction(operation.id, 'cancel')}>
              {operation.status === 'queued' ? '取消' : '跳过'}
            </Button>
          )}
          {operation.status === 'uncertain' && (
            <>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => onAction(operation.id, 'check')}>
                核对
              </Button>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => onAction(operation.id, 'discard')}>
                放弃
              </Button>
            </>
          )}
        </li>
      ))}
    </ul>
  )
}
