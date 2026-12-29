import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  deriveMemoTitle,
  memoChecklistStats,
  memoTargetKey,
  type MemoItem,
  type MemoTarget,
  type MemoTargetSnapshot,
} from '@aiveos/protocol'
import { requestComposerInsert } from '../../lib/composerBridge'
import { downloadBlob } from '../../lib/download'
import { relativeTime } from '../../lib/format'
import { useMemoStore } from '../../lib/memos'
import Markdown from '../Markdown'
import type { CodeMirrorEditorHandle } from './CodeMirrorMarkdownEditor'
import { MemoEditorFooter, type MemoEditorMode, MemoEditorToolbar } from './MemoEditorChrome'
import { extractMarkdownOutline } from './MemoFloatingMenus'
import { insertMemoToComposer, MemoTargetBadge } from './memoUiUtils'

const CodeMirrorMarkdownEditor = lazy(() => import('./CodeMirrorMarkdownEditor'))

export type { MemoEditorMode }

export interface TargetChoice {
  label: string
  target: MemoTarget
  snapshot?: MemoTargetSnapshot
}

export function MemoEditor({
  memo,
  targetChoices,
  runnerName,
  activeContext,
  allowSplitMode = true,
  autoFocus = false,
  onSaved,
  onDeleted,
  onOpenInTab,
  onNavigateTarget,
}: {
  memo: MemoItem
  targetChoices?: TargetChoice[]
  runnerName?: (id?: string) => string | undefined
  activeContext?: { runnerId?: string; cwd?: string; threadId?: string }
  allowSplitMode?: boolean
  autoFocus?: boolean
  onSaved?: (updated: MemoItem) => void
  onDeleted?: (id: string) => void
  onOpenInTab?: (item: MemoItem, split?: boolean) => void
  onNavigateTarget?: (item: MemoItem) => void
}) {
  const updateMemo = useMemoStore((s) => s.updateMemo)
  const deleteMemo = useMemoStore((s) => s.deleteMemo)

  const [title, setTitle] = useState(memo.title ?? '')
  const [content, setContent] = useState(memo.content)
  const [mode, setMode] = useState<MemoEditorMode>('live')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [insertedNotice, setInsertedNotice] = useState(false)
  const [copiedNotice, setCopiedNotice] = useState(false)

  const editorRef = useRef<CodeMirrorEditorHandle>(null)
  const lastSavedRef = useRef({ title: memo.title ?? '', content: memo.content })
  const latestDraftRef = useRef({ title: memo.title ?? '', content: memo.content })
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const memoIdRef = useRef(memo.id)

  useEffect(() => {
    if (memoIdRef.current !== memo.id) {
      memoIdRef.current = memo.id
      setTitle(memo.title ?? '')
      setContent(memo.content)
      lastSavedRef.current = { title: memo.title ?? '', content: memo.content }
      latestDraftRef.current = { title: memo.title ?? '', content: memo.content }
      setSaveState('idle')
      setSaveError(null)
      setConfirmDelete(false)
    }
  }, [memo.id, memo.title, memo.content])

  useEffect(() => {
    if (
      memoIdRef.current === memo.id &&
      latestDraftRef.current.content === lastSavedRef.current.content &&
      memo.content !== lastSavedRef.current.content
    ) {
      setContent(memo.content)
      lastSavedRef.current.content = memo.content
      latestDraftRef.current.content = memo.content
    }
  }, [memo.id, memo.content])

  const flushSave = useCallback(async () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const id = memoIdRef.current
    const draft = latestDraftRef.current
    const last = lastSavedRef.current
    if (draft.title === last.title && draft.content === last.content) return
    setSaveState('saving')
    setSaveError(null)
    try {
      const updated = await updateMemo(id, {
        title: draft.title.trim() ? draft.title.trim() : null,
        content: draft.content,
      })
      lastSavedRef.current = { title: draft.title, content: draft.content }
      setSaveState('saved')
      onSaved?.(updated)
    } catch (err) {
      setSaveState('error')
      setSaveError(err instanceof Error ? err.message : '保存失败')
    }
  }, [onSaved, updateMemo])

  const scheduleSave = useCallback(
    (nextTitle: string, nextContent: string) => {
      latestDraftRef.current = { title: nextTitle, content: nextContent }
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        void flushSave()
      }, 450)
    },
    [flushSave],
  )

  useEffect(
    () => () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        void flushSave()
      }
    },
    [flushSave],
  )

  const handleTitleChange = (next: string) => {
    setTitle(next)
    scheduleSave(next, content)
  }

  const handleContentChange = (next: string) => {
    setContent(next)
    scheduleSave(title, next)
  }

  const handleInsertComposer = () => {
    insertMemoToComposer({ ...memo, title: title.trim() || undefined, content }, activeContext)
    setInsertedNotice(true)
    setTimeout(() => setInsertedNotice(false), 1600)
  }

  const handleSendSelection = useCallback(
    (selectedText: string) => {
      requestComposerInsert({
        text: selectedText,
        runnerId: activeContext?.runnerId ?? (memo.target.type !== 'global' ? memo.target.runnerId : undefined),
        cwd: activeContext?.cwd ?? (memo.target.type === 'project' ? memo.target.projectPath : undefined),
        threadId: activeContext?.threadId ?? (memo.target.type === 'session' ? memo.target.sessionId : undefined),
      })
      setInsertedNotice(true)
      setTimeout(() => setInsertedNotice(false), 1600)
    },
    [activeContext?.cwd, activeContext?.runnerId, activeContext?.threadId, memo.target],
  )

  const handleCopyMarkdown = () => {
    const full = title.trim() ? `# ${title.trim()}\n\n${content}` : content
    void navigator.clipboard?.writeText(full)
    setCopiedNotice(true)
    setTimeout(() => setCopiedNotice(false), 1500)
  }

  const handleExportMarkdown = () => {
    const resolvedTitle = deriveMemoTitle(content, title).replace(/[\\/:*?"<>|]+/g, '_')
    const full = title.trim() ? `# ${title.trim()}\n\n${content}` : content
    downloadBlob(`${resolvedTitle || 'memo'}.md`, new Blob([full], { type: 'text/markdown;charset=utf-8' }))
  }

  const handleTargetChange = async (choiceIndex: number) => {
    const choice = targetChoices?.[choiceIndex]
    if (!choice) return
    const updated = await updateMemo(memo.id, { target: choice.target, targetSnapshot: choice.snapshot })
    onSaved?.(updated)
  }

  const checklist = memoChecklistStats(content)
  const checklistPct = checklist.total > 0 ? Math.round((checklist.checked / checklist.total) * 100) : 0
  const outline = useMemo(() => extractMarkdownOutline(content), [content])
  const effectiveMode = !allowSplitMode && mode === 'split' ? 'live' : mode

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <MemoEditorToolbar
        effectiveMode={effectiveMode}
        allowSplitMode={allowSplitMode}
        saveState={saveState}
        saveError={saveError}
        outline={outline}
        copiedNotice={copiedNotice}
        onSelectMode={setMode}
        onInsertLinePrefix={(prefix) => editorRef.current?.insertLinePrefix(prefix)}
        onToggleWrap={(marker, fallback) => editorRef.current?.toggleWrap(marker, fallback)}
        onInsertSnippet={(before, after, fallback) => editorRef.current?.insertSnippet(before, after, fallback)}
        onScrollToLine={(line) => editorRef.current?.scrollToLine(line)}
        onCopyMarkdown={handleCopyMarkdown}
        onExportMarkdown={handleExportMarkdown}
      />

      <div className="shrink-0 px-7 pt-5 pb-2">
        <div className={effectiveMode === 'split' ? 'w-full' : 'mx-auto w-full max-w-[720px]'}>
          <input
            type="text"
            value={title}
            onChange={(e) => handleTitleChange(e.target.value)}
            onBlur={() => void flushSave()}
            placeholder={deriveMemoTitle(content) !== '未命名备忘' ? deriveMemoTitle(content) : '无标题备忘录'}
            aria-label="备忘录标题"
            className="w-full bg-transparent text-2xl leading-tight font-bold tracking-tight text-foreground placeholder:text-muted-foreground/40 focus:outline-none"
          />
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            {targetChoices && targetChoices.length > 1 ? (
              <select
                aria-label="备忘录归属对象"
                value={Math.max(
                  0,
                  targetChoices.findIndex((c) => JSON.stringify(c.target) === JSON.stringify(memo.target)),
                )}
                onChange={(e) => void handleTargetChange(Number(e.target.value))}
                className="h-6 max-w-[180px] rounded-md border border-border bg-secondary/70 px-1.5 text-[11px] text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {targetChoices.map((choice, idx) => (
                  <option key={memoTargetKey(choice.target)} value={idx}>
                    {choice.label}
                  </option>
                ))}
              </select>
            ) : (
              <MemoTargetBadge
                target={memo.target}
                snapshot={memo.targetSnapshot}
                runnerName={runnerName}
                onClick={onNavigateTarget ? () => onNavigateTarget(memo) : undefined}
              />
            )}
            <span className="text-muted-foreground/75">更新于 {relativeTime(memo.updatedAt) || '刚刚'}</span>
            {checklist.total > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="text-border">
                  ·
                </span>
                <span className="h-1.5 w-14 overflow-hidden rounded-full bg-secondary">
                  <span
                    className={`block h-full rounded-full transition-all duration-200 ${
                      checklistPct === 100 ? 'bg-emerald-400' : 'bg-sky-400'
                    }`}
                    style={{ width: `${checklistPct}%` }}
                  />
                </span>
                <span className={`tabular-nums ${checklistPct === 100 ? 'font-medium text-emerald-400' : ''}`}>
                  {checklist.checked}/{checklist.total}
                </span>
              </span>
            )}
          </div>
        </div>
      </div>

      <div
        className={`min-h-0 flex-1 overflow-hidden ${effectiveMode === 'split' ? 'grid grid-cols-2 divide-x divide-border' : 'flex flex-col'}`}
      >
        {effectiveMode !== 'preview' && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
                  正在加载 Markdown 编辑器…
                </div>
              }
            >
              <CodeMirrorMarkdownEditor
                ref={editorRef}
                value={content}
                onChange={handleContentChange}
                livePreview={effectiveMode !== 'source'}
                centered={effectiveMode !== 'split'}
                autoFocus={autoFocus}
                onSaveShortcut={() => void flushSave()}
                onSendSelection={handleSendSelection}
              />
            </Suspense>
          </div>
        )}
        {(effectiveMode === 'preview' || effectiveMode === 'split') && (
          <div className="scroll-y min-h-0 flex-1 px-7 py-2 text-sm">
            <div className={effectiveMode === 'split' ? 'w-full' : 'mx-auto w-full max-w-[720px]'}>
              {content.trim() ? (
                <Markdown text={content} />
              ) : (
                <div className="flex flex-col items-center gap-2 py-8 text-center text-xs text-muted-foreground">
                  <p>暂无内容</p>
                  {effectiveMode === 'preview' && (
                    <button
                      type="button"
                      onClick={() => setMode('live')}
                      className="rounded-md border border-border bg-secondary px-2.5 py-1 text-xs text-foreground hover:bg-raised"
                    >
                      进入编辑
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <MemoEditorFooter
        memo={memo}
        contentLength={content.length}
        insertedNotice={insertedNotice}
        confirmDelete={confirmDelete}
        canOpenInTab={Boolean(onOpenInTab)}
        onToggleDone={() => void updateMemo(memo.id, { done: !memo.done }).then((u) => onSaved?.(u))}
        onTogglePin={() => void updateMemo(memo.id, { pinned: !memo.pinned }).then((u) => onSaved?.(u))}
        onInsertComposer={handleInsertComposer}
        onOpenInTab={
          onOpenInTab ? () => onOpenInTab({ ...memo, title: title.trim() || undefined, content }, true) : undefined
        }
        onRequestDelete={() => setConfirmDelete(true)}
        onConfirmDelete={async () => {
          await deleteMemo(memo.id)
          onDeleted?.(memo.id)
        }}
      />
    </div>
  )
}
