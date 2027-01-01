import { lazy, Suspense, useDeferredValue, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  deriveMemoTitle,
  memoChecklistStats,
  memoTargetKey,
  type MemoItem,
  type MemoTarget,
  type MemoTargetSnapshot,
} from '@aiveos/protocol'
import { downloadBlob } from '../../lib/download'
import { relativeTime } from '../../lib/format'
import { memoSessionSignal } from '../../lib/memoSession'
import { saveMemoDraft, setMemoDirtyState, trackMemoSave } from '../../lib/memoDrafts'
import { extractMemoConflict, formatMemoError, useMemoStore } from '../../lib/memos'
import Markdown from '../Markdown'
import type { CodeMirrorEditorHandle } from './CodeMirrorMarkdownEditor'
import { MemoDeleteDialog } from './MemoDeleteDialog'
import { MemoEditorBanners, MemoEditorFooter, type MemoEditorMode, MemoEditorToolbar } from './MemoEditorChrome'
import { extractMarkdownOutline } from './MemoFloatingMenus'
import { handleMemoSaveShortcut, MemoTargetBadge } from './memoUiUtils'
import { MemoOutline } from './MemoOutline'
import './memo-preview.css'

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
  allowSplitMode?: boolean
  autoFocus?: boolean
  onSaved?: (updated: MemoItem) => void
  onDeleted?: (id: string) => void
  onOpenInTab?: (item: MemoItem, split?: boolean) => void
  onNavigateTarget?: (item: MemoItem) => void
}) {
  const session = memoSessionSignal()
  const createMemo = useMemoStore((s) => s.createMemo)
  const updateMemo = useMemoStore((s) => s.updateMemo)

  const [outlineOpen, setOutlineOpen] = useState(false)
  const previewRef = useRef<HTMLDivElement>(null)
  const [title, setTitle] = useState(memo.title ?? '')
  const [content, setContent] = useState(memo.content)
  const [mode, setMode] = useState<MemoEditorMode>('live')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [conflictMemo, setConflictMemo] = useState<MemoItem | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [copiedNotice, setCopiedNotice] = useState(false)

  const editorRef = useRef<CodeMirrorEditorHandle>(null)
  const lastSavedRef = useRef({ title: memo.title ?? '', content: memo.content, version: memo.version })
  const latestDraftRef = useRef({ title: memo.title ?? '', content: memo.content })
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savingRef = useRef<{ queued: boolean } | null>(null)
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved
  const memoIdRef = useRef(memo.id)
  const hydratedIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (hydratedIdRef.current === memo.id) return
    if (hydratedIdRef.current) setMemoDirtyState(hydratedIdRef.current, false)
    hydratedIdRef.current = memo.id
    memoIdRef.current = memo.id
    savingRef.current = null

    const serverTitle = memo.title ?? ''
    lastSavedRef.current = { title: serverTitle, content: memo.content, version: memo.version }
    latestDraftRef.current = { title: serverTitle, content: memo.content }
    setTitle(serverTitle)
    setContent(memo.content)
    setMemoDirtyState(memo.id, false)
    setSaveState('idle')
    setSaveError(null)
    setConflictMemo(null)
    setConfirmDelete(false)
  }, [memo.id, memo.title, memo.content, memo.version])

  useEffect(() => {
    if (memoIdRef.current !== memo.id) return
    const isClean =
      latestDraftRef.current.title === lastSavedRef.current.title &&
      latestDraftRef.current.content === lastSavedRef.current.content
    const saved = lastSavedRef.current
    if (
      isClean &&
      !savingRef.current &&
      (memo.version > saved.version || (memo.version === saved.version && memo.content !== saved.content))
    ) {
      setTitle(memo.title ?? '')
      setContent(memo.content)
      lastSavedRef.current = { title: memo.title ?? '', content: memo.content, version: memo.version }
      latestDraftRef.current = { title: memo.title ?? '', content: memo.content }
    }
  }, [memo.id, memo.title, memo.content, memo.version])

  const saveDraft = useCallback(
    async function save(confirmedVersion?: number): Promise<void> {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (session.aborted || useMemoStore.getState().vault.locked) return
      const id = memoIdRef.current
      const draft = latestDraftRef.current
      const last = lastSavedRef.current
      if (confirmedVersion === undefined && draft.title === last.title && draft.content === last.content) {
        setMemoDirtyState(id, false)
        return
      }
      const pending = { queued: false }
      savingRef.current = pending
      setSaveState('saving')
      setSaveError(null)
      try {
        const updated = await saveMemoDraft(updateMemo, id, last, draft, confirmedVersion)
        if (session.aborted || savingRef.current !== pending) return
        lastSavedRef.current = { title: draft.title, content: draft.content, version: updated.version }
        const changed = latestDraftRef.current !== draft
        if (!changed) setMemoDirtyState(id, false)
        setConflictMemo(null)
        setSaveState(changed ? 'idle' : 'saved')
        onSavedRef.current?.(updated)
      } catch (err) {
        if (session.aborted || savingRef.current !== pending) return
        const conflict = extractMemoConflict(err)
        if (conflict) {
          if (timerRef.current) clearTimeout(timerRef.current)
          timerRef.current = null
          setConflictMemo(conflict)
          setSaveState('error')
          setSaveError('版本冲突')
          return
        }
        setSaveState('error')
        setSaveError(formatMemoError(err, '保存失败'))
        return
      } finally {
        if (savingRef.current === pending) savingRef.current = null
      }
      if (pending.queued && latestDraftRef.current !== draft) await save()
    },
    [updateMemo, session],
  )

  const flushSave = useCallback(
    (confirmedVersion?: number) => {
      // A shortcut, blur and autosave can overlap. Use the returned version for the next draft.
      if (savingRef.current) {
        savingRef.current.queued = true
        return
      }
      return trackMemoSave(memoIdRef.current, saveDraft(confirmedVersion))
    },
    [saveDraft],
  )

  const scheduleSave = useCallback(
    (nextTitle: string, nextContent: string) => {
      latestDraftRef.current = { title: nextTitle, content: nextContent }
      setMemoDirtyState(memoIdRef.current, true)
      if (conflictMemo) {
        if (savingRef.current) savingRef.current.queued = true
        return
      }
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        void flushSave()
      }, 450)
    },
    [flushSave, conflictMemo],
  )

  const requestSave = () => {
    if (!conflictMemo) void flushSave()
  }

  useEffect(() => {
    // A sidebar deletion removes the memo before the tab unmounts. Discard its pending autosave.
    const unsubscribe = useMemoStore.subscribe((state, previous) => {
      if (state.summaries === previous.summaries) return
      const id = state.resolveMemoId(memoIdRef.current)
      if (!previous.summaries[id] || state.summaries[id]) return
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = null
      savingRef.current = null
      setMemoDirtyState(memoIdRef.current, false)
    })
    return () => {
      unsubscribe()
      if (timerRef.current) void flushSave()
      setMemoDirtyState(memoIdRef.current, false)
    }
  }, [flushSave])

  const handleTitleChange = (next: string) => {
    setTitle(next)
    scheduleSave(next, content)
  }

  const handleContentChange = (next: string) => {
    setContent(next)
    scheduleSave(title, next)
  }

  const handleAcceptServerVersion = (serverMemo: MemoItem) => {
    setMemoDirtyState(memo.id, false)
    const serverTitle = serverMemo.title ?? ''
    setTitle(serverTitle)
    setContent(serverMemo.content)
    lastSavedRef.current = { title: serverTitle, content: serverMemo.content, version: serverMemo.version }
    latestDraftRef.current = { title: serverTitle, content: serverMemo.content }
    setConflictMemo(null)
    setSaveError(null)
    setSaveState('saved')
    useMemoStore.getState().rememberMemos([serverMemo])
    onSaved?.(serverMemo)
  }

  const handleSaveConflictCopy = async () => {
    if (!conflictMemo) return
    const copyTitle = `${deriveMemoTitle(content, title)} (冲突副本)`
    const created = await createMemo({
      target: memo.target,
      targetSnapshot: memo.targetSnapshot,
      title: copyTitle,
      content,
    })
    handleAcceptServerVersion(conflictMemo)
    onOpenInTab?.(created, false)
  }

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
  const outlineText = useDeferredValue(content)
  const outline = useMemo(() => extractMarkdownOutline(outlineText), [outlineText])
  const effectiveMode = !allowSplitMode && mode === 'split' ? 'live' : mode

  return (
    <div
      className="memo-editor flex h-full min-h-0 min-w-0 flex-col bg-background"
      data-wide={effectiveMode === 'live' && outline.some((item) => item.block)}
      onKeyDownCapture={(event) => handleMemoSaveShortcut(event, requestSave)}
    >
      <MemoEditorToolbar
        effectiveMode={effectiveMode}
        allowSplitMode={allowSplitMode}
        saveState={saveState}
        saveError={saveError}
        hasOutline={outline.length > 0}
        outlineOpen={outlineOpen}
        toggleOutline={() => setOutlineOpen((open) => !open)}
        copiedNotice={copiedNotice}
        onSelectMode={setMode}
        onInsertLinePrefix={(prefix) => editorRef.current?.insertLinePrefix(prefix)}
        onToggleWrap={(marker, fallback) => editorRef.current?.toggleWrap(marker, fallback)}
        onInsertSnippet={(before, after, fallback) => editorRef.current?.insertSnippet(before, after, fallback)}
        onCopyMarkdown={handleCopyMarkdown}
        onExportMarkdown={handleExportMarkdown}
      />

      <MemoEditorBanners
        conflictMemo={conflictMemo}
        onAcceptServerVersion={handleAcceptServerVersion}
        onForceOverwrite={() => void flushSave(conflictMemo?.version)}
        onSaveConflictCopy={() => void handleSaveConflictCopy()}
      />

      <div className="relative flex min-h-0 flex-1">
        {outlineOpen && outline.length > 0 && (
          <MemoOutline
            items={outline}
            close={() => setOutlineOpen(false)}
            jump={(item) => {
              editorRef.current?.scrollToLine(item.line)
              const preview = previewRef.current
              if (!preview) return
              const nodes = preview.querySelectorAll(
                item.block === 'table'
                  ? '.md-table-scroll'
                  : item.block === 'diagram'
                    ? '.md-diagram-block'
                    : 'h1,h2,h3,h4,h5,h6',
              )
              const index = outline.filter((other) => other.block === item.block && other.line < item.line).length
              const target = nodes[index]
              if (target)
                preview.scrollTop += target.getBoundingClientRect().top - preview.getBoundingClientRect().top - 8
            }}
          />
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="shrink-0 px-4 pt-3 pb-2 sm:px-7 sm:pt-5">
            <div className={effectiveMode === 'split' ? 'w-full' : 'memo-reading-width'}>
              <input
                type="text"
                value={title}
                onChange={(e) => handleTitleChange(e.target.value)}
                onBlur={requestSave}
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
                    onSaveShortcut={requestSave}
                    onSource={() => setMode('source')}
                  />
                </Suspense>
              </div>
            )}
            {(effectiveMode === 'preview' || effectiveMode === 'split') && (
              <div ref={previewRef} className="memo-preview scroll-y min-h-0 min-w-0 flex-1 px-4 py-2 text-sm sm:px-7">
                <div className={effectiveMode === 'split' ? 'w-full' : 'memo-reading-width'}>
                  {content.trim() ? (
                    <Markdown text={content} scrollableTables />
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
        </div>
      </div>
      <MemoEditorFooter
        memo={memo}
        contentLength={content.length}
        canOpenInTab={Boolean(onOpenInTab)}
        onTogglePin={() => void updateMemo(memo.id, { pinned: !memo.pinned }).then(onSaved)}
        onOpenInTab={
          onOpenInTab ? () => onOpenInTab({ ...memo, title: title.trim() || undefined, content }, true) : undefined
        }
        onRequestDelete={() => setConfirmDelete(true)}
      />
      {confirmDelete && (
        <MemoDeleteDialog
          request={{ kind: 'delete', id: memo.id, title: deriveMemoTitle(content, title) }}
          onClose={() => setConfirmDelete(false)}
          onDeleted={() => {
            if (timerRef.current) clearTimeout(timerRef.current)
            timerRef.current = null
            setMemoDirtyState(memo.id, false)
            onDeleted?.(memo.id)
          }}
        />
      )}
    </div>
  )
}
