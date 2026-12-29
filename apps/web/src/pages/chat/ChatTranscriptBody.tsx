import type {
  AgentItem,
  ConversationAgent,
  ConversationOperationSummary,
  PlanStep,
  SessionStatus,
  SessionSummary,
  TurnStatus,
} from '@aiveos/protocol'
import { MessageCircleMore } from 'lucide-react'
import { lazy, Suspense, useCallback, useState, type MutableRefObject, type RefObject } from 'react'
import ChatItemList from '../../components/ChatItemList'
import { ThinkingIndicator } from '../../components/LoadingStates'
import PlanCard from '../../components/PlanCard'
import TurnReview from '../../components/TurnReview'
import { conversationTargetLabel } from '../../lib/conversation'
import { conversationText } from '../../lib/exportMarkdown'
import type { FileRef } from '../../lib/fileLink'
import { useMemoStore } from '../../lib/memos'
import { useRunnerId } from '../../lib/runnerScope'
import type { ChatStore, TurnTime } from '../../lib/store'
import { useWorkbenchStoreApi } from '../../lib/workbench'
import type { OptimisticInput } from './types'

const ArtifactReviewDialog = lazy(() => import('../../components/ArtifactReviewDialog'))

export interface ChatTranscriptBodyProps {
  scrollRef: RefObject<HTMLDivElement | null>
  onScroll: () => void
  embedded: boolean
  compact: boolean
  visible: boolean
  loading: boolean
  readOnly: boolean
  isBotSession: boolean
  session: SessionSummary | null
  threadId?: string
  items: AgentItem[]
  chatStore: ChatStore
  turnTimes: Record<string, TurnTime>
  turnTargets: Record<string, ConversationAgent>
  status: SessionStatus
  turnId: string | null
  turnStatus: TurnStatus | null
  running: boolean
  reviewItems: AgentItem[]
  diff: string
  plan: PlanStep[]
  settledPlan: boolean
  hidePlan: boolean
  hasOlder: boolean
  olderCursor: string | null
  loadingOlder: boolean
  olderError: string | null
  isAtBottom: boolean
  inlineDispatchOperation: ConversationOperationSummary | undefined
  optimisticInputs: MutableRefObject<Map<string, OptimisticInput>>
  canForkFromTurn: boolean
  forking: boolean
  onOpenFile: (ref: FileRef) => void
  onDownloadTurn: (id: string, items: AgentItem[]) => void
  onForkTurn: (id: string) => void
  onShowDiff: () => void
  onLoadOlder: () => void
  onScrollToBottom: () => void
}

export function ChatTranscriptBody({
  scrollRef,
  onScroll,
  embedded,
  compact,
  visible,
  loading,
  readOnly,
  isBotSession,
  session,
  threadId,
  items,
  chatStore,
  turnTimes,
  turnTargets,
  status,
  turnId,
  turnStatus,
  running,
  reviewItems,
  diff,
  plan,
  settledPlan,
  hidePlan,
  hasOlder,
  olderCursor,
  loadingOlder,
  olderError,
  isAtBottom,
  inlineDispatchOperation,
  optimisticInputs,
  canForkFromTurn,
  forking,
  onOpenFile,
  onDownloadTurn,
  onForkTurn,
  onShowDiff,
  onLoadOlder,
  onScrollToBottom,
}: ChatTranscriptBodyProps) {
  const runnerId = useRunnerId()
  const workbench = useWorkbenchStoreApi()
  const [mobileArtifact, setMobileArtifact] = useState<{ id: string; title: string } | null>(null)

  const handleOpenArtifact = useCallback(
    (artifact: { id: string; title: string }) => {
      if (!threadId) return
      if (compact) {
        workbench
          .getState()
          .openArtifactTab(
            { threadId, artifactId: artifact.id, title: artifact.title, cwd: session?.cwd, runnerId },
            { inSecondary: true },
          )
      } else {
        setMobileArtifact(artifact)
      }
    },
    [compact, runnerId, session?.cwd, threadId, workbench],
  )

  const handleSaveTurnMemo = useCallback(
    (_turnId: string, turnItems: AgentItem[]) => {
      if (!threadId) return
      const text = conversationText(turnItems, chatStore.getState().streams).trim()
      if (!text) return
      useMemoStore.getState().openCreateSheet({
        target: { type: 'session', runnerId, sessionId: threadId },
        targetSnapshot: {
          sessionTitle: session?.title || '未命名会话',
          projectPath: session?.cwd || undefined,
          projectName: session?.cwd ? session.cwd.split(/[\\/]/).filter(Boolean).pop() : undefined,
        },
        initialContent: text,
      })
    },
    [chatStore, runnerId, session?.cwd, session?.title, threadId],
  )

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className={`scroll-y h-full [overflow-anchor:none] ${embedded ? 'workbench-chat-scroll isolate bg-background px-4 py-5 lg:px-6' : 'mobile-transcript px-4 py-5'}`}
      >
        <div className={embedded ? 'w-full min-w-0' : undefined}>
          {items.length === 0 && !inlineDispatchOperation && !loading && !embedded && !readOnly ? (
            <div className="mx-auto flex max-w-sm flex-col items-center gap-2 px-4 pt-[18dvh] text-center">
              <MessageCircleMore aria-hidden className="mb-2 size-8 text-muted-foreground" strokeWidth={1.5} />
              <h2 className="text-lg font-semibold">{isBotSession ? '开始与该 Bot 对话' : '想先处理什么任务？'}</h2>
              <p
                className={`max-w-full text-sm leading-6 text-muted-foreground ${isBotSession ? 'break-words' : 'break-all'}`}
              >
                {isBotSession
                  ? '你可以让它汇总已授权会话的进展、排查待审批或异常，或向授权会话派发续接指令。'
                  : session?.cwd || '在下方输入任务，开始会话'}
              </p>
            </div>
          ) : (
            items.length === 0 &&
            !inlineDispatchOperation &&
            !loading && (
              <div className={`text-center text-sm text-muted-foreground ${embedded ? 'px-3 pt-14' : 'mt-16'}`}>
                {readOnly
                  ? '还没有可查看的历史消息。'
                  : isBotSession
                    ? '开始与该 Bot 对话。你可以让它汇总已授权会话的进展、排查待审批或异常，或向授权会话派发续接指令。'
                    : `还没有消息。在下面输入任务，代理会在 ${session?.cwd ?? '工作目录'} 中执行。`}
              </div>
            )
          )}
          {hasOlder && !olderCursor && (
            <div className="mb-3 rounded-lg border border-border bg-secondary/50 px-3 py-2 text-center text-[11px] text-muted-foreground">
              以上还有更早的记录（未加载）
            </div>
          )}
          <ChatItemList
            items={items}
            chatStore={chatStore}
            turnTimes={turnTimes}
            turnTargets={turnTargets}
            cwd={session?.cwd}
            running={
              turnStatus === 'inProgress' ||
              status === 'working' ||
              status === 'waitingApproval' ||
              status === 'waitingInput'
            }
            activeTurnId={turnId}
            onOpenFile={onOpenFile}
            onOpenArtifact={threadId ? handleOpenArtifact : undefined}
            onDownloadTurn={onDownloadTurn}
            onSaveTurnMemo={threadId ? handleSaveTurnMemo : undefined}
            onForkTurn={canForkFromTurn ? onForkTurn : undefined}
            forking={forking}
            desktop={compact}
          />
          {inlineDispatchOperation &&
            (() => {
              const draft = optimisticInputs.current.get(inlineDispatchOperation.id)
              const text = draft?.text || inlineDispatchOperation.preview || ''
              const images = draft?.images ?? []
              return (
                <div className={compact ? 'space-y-2.5 pb-3' : 'space-y-3 pb-4'}>
                  {(text || images.length > 0) && (
                    <div className="my-1 flex min-w-0 flex-col items-end">
                      <div
                        className={`max-w-[85%] wrap-break-word rounded-2xl rounded-tr-xs border border-white/10 bg-[#22242d] px-4 py-2.5 leading-relaxed whitespace-pre-wrap text-foreground shadow-sm ${compact ? 'text-sm' : 'text-[15px]'}`}
                      >
                        {images.length > 0 && (
                          <div className={text ? 'mb-2 flex flex-col gap-2' : 'flex flex-col gap-2'}>
                            {images.map((src, index) => (
                              <img
                                key={`${inlineDispatchOperation.id}-img-${index}`}
                                src={src}
                                alt=""
                                className="max-h-[50dvh] w-auto max-w-full rounded-lg border border-white/10 object-contain"
                              />
                            ))}
                          </div>
                        )}
                        {text}
                      </div>
                    </div>
                  )}
                  <ThinkingIndicator
                    compact={compact}
                    prefix={conversationTargetLabel(inlineDispatchOperation.target)}
                    label={inlineDispatchOperation.submitted ? '正在思考…' : '正在连接…'}
                  />
                </div>
              )
            })()}
          {visible && !running && !readOnly && threadId && session?.cwd && turnStatus === 'completed' && (
            <TurnReview
              key={reviewItems[0]?.id ?? turnId}
              items={reviewItems}
              hasDiff={!!diff.trim()}
              showDiff={onShowDiff}
              desktop={embedded}
              cwd={session.cwd}
              threadId={threadId}
            />
          )}
          {settledPlan && !hidePlan && (
            <div className="mt-4">
              <PlanCard
                title={plan.every((step) => step.status === 'completed') ? '计划已完成' : '本轮计划'}
                steps={plan}
                compact
                collapsible
                onReview={threadId ? () => handleOpenArtifact({ id: 'plan:latest', title: '执行计划清单' }) : undefined}
              />
            </div>
          )}
        </div>
      </div>

      {(loadingOlder || olderError) && (
        <div className="pointer-events-none absolute inset-x-0 top-2 z-20 flex justify-center">
          {loadingOlder ? (
            <div className="rounded-full border border-border bg-secondary/95 px-3.5 py-1.5 text-[11px] text-muted-foreground shadow-lg backdrop-blur-md">
              正在加载更早的消息…
            </div>
          ) : (
            <button
              type="button"
              onClick={onLoadOlder}
              className="tap pointer-events-auto rounded-full border border-destructive/40 bg-background/95 px-3.5 py-1.5 text-[11px] text-destructive shadow-lg backdrop-blur-md"
            >
              加载更早的消息失败，点击重试
            </button>
          )}
        </div>
      )}

      {!isAtBottom && (
        <button
          type="button"
          onClick={onScrollToBottom}
          className={`absolute bottom-3 right-4 z-20 flex items-center gap-1.5 border border-border bg-secondary/90 px-3.5 text-xs font-medium text-primary shadow-xl backdrop-blur-md transition-all ${compact ? 'rounded-md py-1.5' : 'tap rounded-full py-2'}`}
        >
          <span>跳转至最新</span>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="size-4"
          >
            <path d="M19 14l-7 7-7-7M12 21V3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}

      {mobileArtifact && threadId && (
        <Suspense fallback={null}>
          <ArtifactReviewDialog
            threadId={threadId}
            artifactId={mobileArtifact.id}
            runnerId={runnerId}
            cwd={session?.cwd}
            title={mobileArtifact.title}
            items={items}
            plan={plan}
            onOpenFile={onOpenFile}
            onClose={() => setMobileArtifact(null)}
          />
        </Suspense>
      )}
    </div>
  )
}
