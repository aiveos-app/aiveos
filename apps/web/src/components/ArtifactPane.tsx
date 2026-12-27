import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentItem, PlanStep } from '@aiveos/protocol'
import {
  CheckCircle2,
  Code2,
  Eye,
  FileText,
  ListChecks,
  LoaderCircle,
  MessageSquarePlus,
  Play,
  Send,
  X,
} from 'lucide-react'
import { getRunnerApi } from '../lib/api'
import { getRunnerApprovalStore } from '../lib/approvals'
import {
  type ArtifactBlock,
  extractSessionArtifacts,
  formatArtifactApprovalPrompt,
  formatArtifactReviewPrompt,
  type SessionArtifact,
  splitArtifactBlocks,
} from '../lib/artifacts'
import { artifactStoreKey, emptyArtifactEntry, useArtifactReviewStore } from '../lib/artifactStore'
import { requestComposerInsert } from '../lib/composerBridge'
import type { FileRef } from '../lib/fileLink'
import { useRunnerId } from '../lib/runnerScope'
import { useMountedChat } from '../lib/store'
import { getRunnerSocket } from '../lib/ws'
import { ArtifactBlockList, type SelectionDraft } from './artifact/ArtifactBlockList'
import { useArtifactSelection } from './artifact/useArtifactSelection'
import { Button } from './ui/button'

const SANDBOX_CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:;">`

function sandboxedHtml(raw: string): string {
  if (/<head[\s>]/i.test(raw)) return raw.replace(/<head([\s>])/i, `<head$1${SANDBOX_CSP}`)
  return `<!doctype html><html><head>${SANDBOX_CSP}</head><body>${raw}</body></html>`
}

export default function ArtifactPane({
  threadId,
  artifactId,
  runnerId: propRunnerId,
  cwd,
  fallbackTitle,
  desktop = true,
  overrideItems,
  overridePlan,
  onOpenFile,
  onApproved,
}: {
  threadId: string
  artifactId: string
  runnerId?: string
  cwd?: string
  fallbackTitle?: string
  desktop?: boolean
  overrideItems?: AgentItem[]
  overridePlan?: PlanStep[]
  onOpenFile?: (ref: FileRef) => void
  onApproved?: () => void
}) {
  const scopeRunner = useRunnerId()
  const runnerId = propRunnerId ?? scopeRunner
  const mountedItems = useMountedChat(threadId, (s) => s.items)
  const mountedPlan = useMountedChat(threadId, (s) => s.plan)
  const [fetchedItems, setFetchedItems] = useState<AgentItem[] | null>(null)
  const [loadingFallback, setLoadingFallback] = useState(false)

  const items = overrideItems ?? (mountedItems.length > 0 ? mountedItems : (fetchedItems ?? mountedItems))
  const livePlan = overridePlan ?? mountedPlan
  const storeKey = artifactStoreKey(runnerId, threadId, artifactId)

  const liveArtifacts = useMemo(() => extractSessionArtifacts(items, livePlan), [items, livePlan])
  const liveArtifact = useMemo(
    () =>
      liveArtifacts.find((entry) => entry.id === artifactId) ??
      (artifactId === 'plan:latest' ? liveArtifacts[0] : undefined),
    [liveArtifacts, artifactId],
  )
  const snapshot = useArtifactReviewStore((s) => s.snapshots[storeKey])
  const setSnapshot = useArtifactReviewStore((s) => s.setSnapshot)
  const entry = useArtifactReviewStore((s) => s.entries[storeKey] ?? emptyArtifactEntry())
  const addAnnotation = useArtifactReviewStore((s) => s.addAnnotation)
  const removeAnnotation = useArtifactReviewStore((s) => s.removeAnnotation)
  const clearAnnotations = useArtifactReviewStore((s) => s.clearAnnotations)
  const setApprovalState = useArtifactReviewStore((s) => s.setApprovalState)

  useEffect(() => {
    if (liveArtifact) setSnapshot(storeKey, liveArtifact)
  }, [liveArtifact, setSnapshot, storeKey])

  // Fallback transcript load when an artifact tab is restored after reload before its chat tab mounts.
  useEffect(() => {
    if (overrideItems || mountedItems.length > 0 || snapshot || !threadId) return
    let active = true
    setLoadingFallback(true)
    void getRunnerApi(runnerId)
      .session(threadId, { items: 60 })
      .then((res) => {
        if (active) setFetchedItems(res.turns.flatMap((t) => t.items))
      })
      .catch(() => {
        if (active) setFetchedItems([])
      })
      .finally(() => {
        if (active) setLoadingFallback(false)
      })
    return () => {
      active = false
    }
  }, [mountedItems.length, overrideItems, runnerId, snapshot, threadId])

  const artifact: SessionArtifact | undefined = liveArtifact ?? snapshot
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null)
  const [viewMode, setViewMode] = useState<'review' | 'source' | 'html'>('review')
  const [activeDraft, setActiveDraft] = useState<SelectionDraft | null>(null)
  const [commentText, setCommentText] = useState('')
  const [feedback, setFeedback] = useState<string | null>(null)
  const [approving, setApproving] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)

  const revision = useMemo(() => {
    if (!artifact) return undefined
    if (selectedVersion !== null) {
      return artifact.revisions.find((r) => r.version === selectedVersion) ?? artifact.latest
    }
    return artifact.latest
  }, [artifact, selectedVersion])

  const blocks = useMemo(() => (revision ? splitArtifactBlocks(revision.content) : []), [revision])
  const { floatingSelection, clearFloatingSelection, handleMouseUp } = useArtifactSelection({
    blocks,
    enabled: viewMode === 'review',
    containerRef: contentRef,
  })

  const openBlockAnnotation = useCallback(
    (block: ArtifactBlock, quote?: string) => {
      clearFloatingSelection()
      setActiveDraft({
        blockIndex: block.index,
        heading: block.heading,
        quote: (quote ?? block.plainText).slice(0, 260),
      })
      setCommentText('')
      setFeedback(null)
    },
    [clearFloatingSelection],
  )

  const saveDraftAnnotation = useCallback(
    (sendImmediately: boolean) => {
      if (!activeDraft || !commentText.trim() || !artifact) return
      const payload = {
        blockIndex: activeDraft.blockIndex,
        heading: activeDraft.heading,
        quote: activeDraft.quote,
        comment: commentText.trim(),
      }
      if (sendImmediately) {
        const prompt = formatArtifactReviewPrompt(artifact.title, [
          ...entry.annotations,
          { ...payload, id: 'now', createdAt: Date.now() },
        ])
        const delivered = requestComposerInsert({ runnerId, threadId, cwd, text: prompt, send: true })
        clearAnnotations(storeKey)
        setApprovalState(storeKey, 'changesRequested')
        setFeedback(delivered ? '已发送批注意见给 Agent 修订' : '已保存批注意见，切回会话后自动填入')
      } else {
        addAnnotation(storeKey, payload)
        setFeedback('已加入批注清单，可继续批注或统一提交。')
      }
      setActiveDraft(null)
      setCommentText('')
    },
    [
      activeDraft,
      addAnnotation,
      artifact,
      clearAnnotations,
      commentText,
      cwd,
      entry.annotations,
      runnerId,
      setApprovalState,
      storeKey,
      threadId,
    ],
  )

  const submitAllAnnotations = useCallback(() => {
    if (!artifact || entry.annotations.length === 0) return
    const prompt = formatArtifactReviewPrompt(artifact.title, entry.annotations)
    const delivered = requestComposerInsert({ runnerId, threadId, cwd, text: prompt, send: true })
    clearAnnotations(storeKey)
    setApprovalState(storeKey, 'changesRequested')
    setFeedback(delivered ? '已提交全部批注意见给 Agent' : '已保存批注意见，切回会话后自动填入')
  }, [artifact, clearAnnotations, cwd, entry.annotations, runnerId, setApprovalState, storeKey, threadId])

  const approveAndProceed = useCallback(async () => {
    if (!artifact || approving) return
    setApproving(true)
    setFeedback(null)
    try {
      const pendingApprovals = getRunnerApprovalStore(runnerId)
        .getState()
        .pending.filter((req) => req.threadId === threadId && !req.questions?.length)
      const planApproval = pendingApprovals.find(
        (req) => req.type === 'other' || /plan|proceed|feedback|artifact/i.test(req.title),
      )

      if (planApproval && entry.annotations.length === 0) {
        await getRunnerSocket(runnerId).answerApproval(planApproval.requestId, 'accept')
        setApprovalState(storeKey, 'approved')
        setFeedback('已批准方案，Agent 正在继续执行。')
        onApproved?.()
        return
      }

      const prompt = formatArtifactApprovalPrompt(artifact.title, entry.annotations)
      const delivered = requestComposerInsert({ runnerId, threadId, cwd, text: prompt, send: true })
      clearAnnotations(storeKey)
      setApprovalState(storeKey, 'approved')
      setFeedback(delivered ? '已批准方案并通知 Agent 开始执行。' : '已生成批准指令，切回会话后自动填入。')
      onApproved?.()
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : '批准执行失败')
    } finally {
      setApproving(false)
    }
  }, [
    approving,
    artifact,
    clearAnnotations,
    cwd,
    entry.annotations,
    onApproved,
    runnerId,
    setApprovalState,
    storeKey,
    threadId,
  ])

  if (!artifact || !revision) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
        {loadingFallback ? (
          <LoaderCircle aria-hidden="true" className="size-6 animate-spin text-primary" />
        ) : (
          <FileText aria-hidden="true" className="size-7 opacity-60" />
        )}
        <p className="font-medium text-foreground">
          {loadingFallback ? '正在恢复交付物内容…' : fallbackTitle || '暂无可审阅的交付物'}
        </p>
        {!loadingFallback && <p>当 Agent 生成执行计划或 Artifact 文档时，会在这里展示并支持划词批注与批准执行。</p>}
      </div>
    )
  }

  const isHtml = artifact.artifactType === 'html'
  const statusBadge =
    entry.approvalState === 'approved'
      ? { label: '已批准执行', cls: 'border-success/40 bg-success/15 text-success' }
      : entry.approvalState === 'changesRequested'
        ? { label: '待修订', cls: 'border-warning/40 bg-warning/15 text-warning' }
        : { label: '待审阅', cls: 'border-primary/35 bg-primary/10 text-primary' }

  return (
    <section aria-label={`审阅交付物 · ${artifact.title}`} className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card/50 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {artifact.artifactType === 'plan' ? (
            <ListChecks aria-hidden="true" className="size-4 shrink-0 text-primary" />
          ) : (
            <FileText aria-hidden="true" className="size-4 shrink-0 text-primary" />
          )}
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold text-foreground">{artifact.title}</h2>
            {artifact.summary && <p className="truncate text-[11px] text-muted-foreground">{artifact.summary}</p>}
          </div>
        </div>

        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}>
          {statusBadge.label}
        </span>

        {artifact.revisions.length > 1 && (
          <select
            aria-label="选择修订版本"
            value={revision.version}
            onChange={(event) => setSelectedVersion(Number(event.target.value))}
            className="h-7 rounded-md border border-border bg-secondary px-1.5 text-xs text-foreground outline-none"
          >
            {artifact.revisions.map((rev) => (
              <option key={rev.version} value={rev.version}>
                v{rev.version}
                {rev.version === artifact.latest.version ? '（最新）' : ''}
              </option>
            ))}
          </select>
        )}

        <div className="flex items-center rounded-md border border-border bg-secondary/60 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setViewMode('review')}
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
              viewMode === 'review' ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground'
            }`}
          >
            <Eye className="size-3" />
            批注
          </button>
          <button
            type="button"
            onClick={() => setViewMode('source')}
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
              viewMode === 'source' ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground'
            }`}
          >
            <Code2 className="size-3" />
            源码
          </button>
          {isHtml && (
            <button
              type="button"
              onClick={() => setViewMode('html')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                viewMode === 'html' ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground'
              }`}
            >
              预览
            </button>
          )}
        </div>
      </header>

      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-secondary/35 px-3 py-1.5 text-[11px] text-muted-foreground">
        <span>
          {feedback ? (
            <span role="status" className="font-medium text-primary">
              {feedback}
            </span>
          ) : desktop ? (
            '划选任意文字或点击段落右侧「批注」收集修改意见，审阅完成后可一键批准执行。'
          ) : (
            '轻点任意段落可添加批注，审阅完成后可一键批准执行。'
          )}
        </span>
        {feedback && (
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setFeedback(null)}
            className="rounded p-0.5 hover:bg-secondary"
          >
            <X className="size-3" />
          </button>
        )}
      </div>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: listens for text selection mouseup on rendered markdown */}
      <div ref={contentRef} onMouseUp={handleMouseUp} className="scroll-y relative min-h-0 flex-1 px-4 py-4">
        {floatingSelection && viewMode === 'review' && (
          <div
            style={{ top: floatingSelection.top, left: floatingSelection.left }}
            className="absolute z-20 flex items-center gap-1 rounded-lg border border-primary/40 bg-popover px-2 py-1 shadow-lg"
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                const block = blocks[floatingSelection.blockIndex]
                if (block) openBlockAnnotation(block, floatingSelection.quote)
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:opacity-85"
            >
              <MessageSquarePlus className="size-3.5" />
              批注选中内容
            </button>
          </div>
        )}

        {viewMode === 'html' && isHtml ? (
          <iframe
            title={artifact.title}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={sandboxedHtml(revision.content)}
            className="h-full min-h-[420px] w-full rounded-lg border border-border bg-white"
          />
        ) : viewMode === 'source' ? (
          <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-card p-3 font-mono text-xs leading-relaxed text-foreground">
            {revision.content}
          </pre>
        ) : (
          <ArtifactBlockList
            blocks={blocks}
            annotations={entry.annotations}
            activeDraft={activeDraft}
            commentText={commentText}
            cwd={cwd}
            desktop={desktop}
            onOpenFile={onOpenFile}
            onStartAnnotate={openBlockAnnotation}
            onCancelDraft={() => {
              setActiveDraft(null)
              setCommentText('')
            }}
            onCommentChange={setCommentText}
            onSaveDraft={saveDraftAnnotation}
            onRemoveAnnotation={(id) => removeAnnotation(storeKey, id)}
          />
        )}
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-card/70 px-3 py-2.5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {entry.annotations.length > 0 ? (
            <>
              <span className="font-medium text-foreground">待提交批注：{entry.annotations.length} 条</span>
              <button
                type="button"
                onClick={() => clearAnnotations(storeKey)}
                className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                清空
              </button>
            </>
          ) : entry.approvalState === 'approved' ? (
            <span className="inline-flex items-center gap-1 text-success">
              <CheckCircle2 className="size-3.5" />
              方案已批准
            </span>
          ) : (
            <span>可先批注多处再统一提交，或直接批准执行</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {entry.annotations.length > 0 && (
            <Button type="button" size="sm" variant="outline" onClick={submitAllAnnotations}>
              <Send className="size-3.5" />
              提交修改意见（{entry.annotations.length}）
            </Button>
          )}
          <Button type="button" size="sm" disabled={approving} onClick={() => void approveAndProceed()}>
            <Play className="size-3.5" />
            {entry.annotations.length > 0 ? `附意见批准执行（${entry.annotations.length}）` : '批准执行'}
          </Button>
        </div>
      </footer>
    </section>
  )
}
