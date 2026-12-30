import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  deriveMemoTitle,
  memoTargetKey,
  type MemoItem,
  type MemoSummary,
  type MemoTarget,
  type MemoTargetSnapshot,
  type MemoTargetType,
} from '@aiveos/protocol'
import { ArrowLeft, CloudOff, Lock, Plus, Search, Shield, NotebookPen } from 'lucide-react'
import { api } from '../../lib/api'
import { filterMemoSummaries, sortMemoSummaries } from '../../lib/memoStoreHelpers'
import { isMemoVaultLockedError, useMemoStore } from '../../lib/memos'
import Sheet from '../Sheet'
import { MemoCard, type MemoCardItem } from './MemoCard'
import { MemoEditor, type TargetChoice } from './MemoEditor'
import { MemoSecuritySheet } from './MemoSecuritySheet'
import { MemoVaultLockView } from './MemoVaultLockView'
import { handleMemoSaveShortcut, MemoTargetBadge, MemoTargetOption, resolveMemoTargetLabel } from './memoUiUtils'
import { VirtualMemoList } from './VirtualMemoList'

export default function MemoSheetHost({
  desktop = false,
  runnerName,
  activeContext,
  onOpenMemoTab,
  onNavigateTarget,
}: {
  desktop?: boolean
  runnerName?: (id?: string) => string | undefined
  activeContext?: { runnerId?: string; cwd?: string; threadId?: string }
  onOpenMemoTab?: (item: MemoCardItem, split?: boolean) => void
  onNavigateTarget?: (item: MemoCardItem) => void
}) {
  const sheet = useMemoStore((s) => s.sheet)
  const closeSheet = useMemoStore((s) => s.closeSheet)
  const summaries = useMemoStore((s) => s.summaries)
  const indexLoaded = useMemoStore((s) => s.indexLoaded)
  const vault = useMemoStore((s) => s.vault)
  const syncState = useMemoStore((s) => s.syncState)
  const pendingOpsCount = useMemoStore((s) => s.pendingOpsCount)
  const loadIndex = useMemoStore((s) => s.loadIndex)
  const syncDelta = useMemoStore((s) => s.syncDelta)
  const flushOutbox = useMemoStore((s) => s.flushOutbox)
  const loadMemo = useMemoStore((s) => s.loadMemo)
  const lockVault = useMemoStore((s) => s.lockVault)
  const markVaultLocked = useMemoStore((s) => s.markVaultLocked)
  const openSecuritySheet = useMemoStore((s) => s.openSecuritySheet)
  const createMemo = useMemoStore((s) => s.createMemo)

  const [editingMemo, setEditingMemo] = useState<MemoItem | null>(null)
  const [loadingMemo, setLoadingMemo] = useState(false)
  const [quickDraft, setQuickDraft] = useState('')
  const [savingQuick, setSavingQuick] = useState(false)

  const [allType, setAllType] = useState<MemoTargetType | 'all'>('all')
  const [allQuery, setAllQuery] = useState('')
  const [deepMatches, setDeepMatches] = useState<MemoSummary[]>([])

  const [createChoiceIdx, setCreateChoiceIdx] = useState(0)
  const [createTitle, setCreateTitle] = useState('')
  const [createContent, setCreateContent] = useState('')

  const createChoices = useMemo<TargetChoice[]>(() => {
    if (sheet?.mode !== 'create') return []
    const base: TargetChoice[] = []
    const snap = sheet.targetSnapshot
    const pushUnique = (label: string, target: MemoTarget, snapshot?: MemoTargetSnapshot) => {
      const key = memoTargetKey(target)
      if (!base.some((c) => memoTargetKey(c.target) === key)) base.push({ label, target, snapshot })
    }
    pushUnique(resolveMemoTargetLabel(sheet.target, snap, runnerName), sheet.target, snap)
    if (sheet.target.type === 'session') {
      if (snap?.projectPath) {
        pushUnique(
          `项目 · ${snap.projectName || snap.projectPath.split(/[\\/]/).filter(Boolean).pop() || snap.projectPath}`,
          { type: 'project', runnerId: sheet.target.runnerId, projectPath: snap.projectPath },
          { runnerName: snap.runnerName, projectName: snap.projectName, projectPath: snap.projectPath },
        )
      }
      pushUnique(
        `机器 · ${runnerName?.(sheet.target.runnerId) || snap?.runnerName || sheet.target.runnerId}`,
        { type: 'runner', runnerId: sheet.target.runnerId },
        { runnerName: snap?.runnerName },
      )
    } else if (sheet.target.type === 'project') {
      pushUnique(
        `机器 · ${runnerName?.(sheet.target.runnerId) || snap?.runnerName || sheet.target.runnerId}`,
        { type: 'runner', runnerId: sheet.target.runnerId },
        { runnerName: snap?.runnerName },
      )
    }
    pushUnique('全局备忘', { type: 'global' }, undefined)
    return base
  }, [sheet, runnerName])

  useEffect(() => {
    if (!sheet) {
      setEditingMemo(null)
      setQuickDraft('')
      setCreateTitle('')
      setCreateContent('')
      setCreateChoiceIdx(0)
      return
    }
    if (!indexLoaded) void loadIndex()
    else if (!vault.locked) void syncDelta()

    if (sheet.mode === 'memo') {
      setEditingMemo(sheet.initialMemo ?? useMemoStore.getState().cache[sheet.memoId] ?? null)
    } else if (sheet.mode === 'create') {
      setEditingMemo(null)
      setCreateChoiceIdx(0)
      setCreateTitle(sheet.initialTitle ?? '')
      setCreateContent(sheet.initialContent ?? '')
    } else {
      setEditingMemo(null)
    }
  }, [sheet, indexLoaded, vault.locked, loadIndex, syncDelta])

  // Load full body on demand when opening a specific memo
  useEffect(() => {
    if (sheet?.mode !== 'memo' || vault.locked) return
    const controller = new AbortController()
    setLoadingMemo(!sheet.initialMemo && !useMemoStore.getState().cache[sheet.memoId])
    void loadMemo(sheet.memoId, controller.signal)
      .then((memo) => {
        if (!controller.signal.aborted) setEditingMemo(memo)
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoadingMemo(false)
      })
    return () => controller.abort()
  }, [sheet, vault.locked, loadMemo])

  // Stop downloading encrypted batches as soon as the user changes the search.
  useEffect(() => {
    if (sheet?.mode !== 'all' || vault.locked || !allQuery.trim()) {
      setDeepMatches([])
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void api
        .memoSummaries(
          { type: allType === 'all' ? undefined : allType, q: allQuery.trim(), limit: 100 },
          controller.signal,
        )
        .then(({ data }) => {
          if (!controller.signal.aborted) setDeepMatches(data)
        })
        .catch((err: unknown) => {
          if (isMemoVaultLockedError(err)) markVaultLocked()
        })
    }, 260)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [sheet?.mode, vault.locked, allType, allQuery, markVaultLocked])

  const items = useMemo(() => {
    if (!sheet || vault.locked) return []
    if (sheet.mode === 'target') {
      return filterMemoSummaries(summaries, { targetKey: memoTargetKey(sheet.target) })
    }
    if (sheet.mode === 'all') {
      const local = filterMemoSummaries(summaries, { type: allType, q: allQuery.trim() || undefined })
      if (!allQuery.trim() || deepMatches.length === 0) return local
      const seen = new Set(local.map((m) => m.id))
      const merged = [...local, ...deepMatches.filter((m) => summaries[m.id] && !seen.has(m.id))]
      merged.sort(sortMemoSummaries)
      return merged
    }
    return []
  }, [sheet, vault.locked, summaries, allType, allQuery, deepMatches])

  const handleOpenEntry = useCallback(
    async (entry: MemoCardItem) => {
      if ('content' in entry) {
        setEditingMemo(entry)
        return
      }
      setLoadingMemo(true)
      try {
        const full = await loadMemo(entry.id)
        setEditingMemo(full)
      } finally {
        setLoadingMemo(false)
      }
    },
    [loadMemo],
  )

  const handleQuickAdd = useCallback(async () => {
    const trimmed = quickDraft.trim()
    if (!trimmed || savingQuick || !sheet) return
    const target: MemoTarget = sheet.mode === 'target' ? sheet.target : { type: 'global' }
    const snapshot = sheet.mode === 'target' ? sheet.targetSnapshot : undefined
    setSavingQuick(true)
    try {
      await createMemo({ target, targetSnapshot: snapshot, content: trimmed })
      setQuickDraft('')
    } finally {
      setSavingQuick(false)
    }
  }, [createMemo, quickDraft, savingQuick, sheet])

  const handleCreateSubmit = useCallback(async () => {
    const choice = createChoices[createChoiceIdx] ?? createChoices[0]
    if (!choice || savingQuick) return
    if (!createContent.trim() && !createTitle.trim()) return
    setSavingQuick(true)
    try {
      const created = await createMemo({
        target: choice.target,
        targetSnapshot: choice.snapshot,
        title: createTitle.trim() || undefined,
        content: createContent,
      })
      setEditingMemo(created)
    } finally {
      setSavingQuick(false)
    }
  }, [createChoiceIdx, createChoices, createContent, createMemo, createTitle, savingQuick])

  const openInTab = onOpenMemoTab
    ? (item: MemoCardItem, split?: boolean) => {
        onOpenMemoTab(item, split)
        closeSheet()
      }
    : undefined

  const navigateAndClose = onNavigateTarget
    ? (item: MemoCardItem) => {
        onNavigateTarget(item)
        closeSheet()
      }
    : undefined

  const title = !sheet
    ? ''
    : editingMemo
      ? deriveMemoTitle(editingMemo.content, editingMemo.title)
      : sheet.mode === 'target'
        ? `备忘录 · ${resolveMemoTargetLabel(sheet.target, sheet.targetSnapshot, runnerName)}`
        : sheet.mode === 'create'
          ? '新建备忘录'
          : sheet.mode === 'all'
            ? '全部备忘录'
            : '备忘录'

  return (
    <>
      <MemoSecuritySheet />
      {sheet && (
        <Sheet
          title={title}
          closeLabel="关闭"
          wide={Boolean(editingMemo && desktop)}
          centeredMaxWidth={sheet.mode === 'create' && !vault.locked && !editingMemo ? 'max-w-4xl' : undefined}
          onClose={closeSheet}
        >
          {vault.locked ? (
            <MemoVaultLockView compact />
          ) : loadingMemo && !editingMemo ? (
            <p className="py-12 text-center text-xs text-muted-foreground">正在加载备忘录正文…</p>
          ) : editingMemo ? (
            <div className="flex h-[min(70dvh,38rem)] flex-col">
              {sheet.mode !== 'memo' && (
                <div className="flex shrink-0 items-center border-b border-border/60 px-3 py-1.5">
                  <button
                    type="button"
                    onClick={() => setEditingMemo(null)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <ArrowLeft className="size-3.5" />
                    返回列表
                  </button>
                </div>
              )}
              <div className="min-h-0 flex-1">
                <MemoEditor
                  memo={editingMemo}
                  runnerName={runnerName}
                  activeContext={activeContext}
                  allowSplitMode={desktop}
                  autoFocus
                  onSaved={(updated) => setEditingMemo(updated)}
                  onDeleted={() => {
                    if (sheet.mode === 'memo' || sheet.mode === 'create') closeSheet()
                    else setEditingMemo(null)
                  }}
                  onOpenInTab={openInTab}
                  onNavigateTarget={navigateAndClose}
                />
              </div>
            </div>
          ) : sheet.mode === 'create' ? (
            <div
              className="flex h-[min(70dvh,42rem)] min-h-80 flex-col gap-3 p-4 sm:px-5 sm:pb-5"
              onKeyDownCapture={(event) => handleMemoSaveShortcut(event, handleCreateSubmit)}
            >
              <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                <span className="shrink-0 text-xs text-muted-foreground">关联到</span>
                <fieldset
                  aria-label="关联到"
                  className={`min-w-0 flex-wrap gap-2 ${createChoices.length > 1 ? 'grid grid-cols-2 sm:flex' : 'flex'}`}
                >
                  {createChoices.map((choice, idx) => (
                    <MemoTargetOption
                      key={memoTargetKey(choice.target)}
                      type={choice.target.type}
                      label={choice.label}
                      selected={createChoiceIdx === idx}
                      onSelect={() => setCreateChoiceIdx(idx)}
                    />
                  ))}
                </fieldset>
              </div>
              <input
                type="text"
                aria-label="备忘录标题"
                value={createTitle}
                onChange={(e) => setCreateTitle(e.target.value)}
                placeholder="可选标题（默认取正文首行）"
                className="w-full shrink-0 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-base font-medium text-foreground placeholder:text-muted-foreground/60 focus:border-primary/60 focus:outline-none sm:text-sm"
              />
              <textarea
                // biome-ignore lint/a11y/noAutofocus: explicit user action opened the create memo dialog
                autoFocus
                aria-label="备忘录正文"
                value={createContent}
                onChange={(e) => setCreateContent(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    void handleCreateSubmit()
                  }
                }}
                placeholder="使用 Markdown 编写备忘，支持 #标签、- [ ] 待办、代码块…"
                className="min-h-24 w-full flex-1 resize-none rounded-lg border border-border bg-secondary/40 p-3 font-mono text-base leading-relaxed text-foreground placeholder:text-muted-foreground/60 focus:border-primary/60 focus:outline-none sm:p-4 sm:text-sm sm:leading-6"
              />
              <div className="flex shrink-0 items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  支持 Markdown<span className="hidden sm:inline"> · ⌘/Ctrl + Enter 快速保存</span>
                </span>
                <button
                  type="button"
                  disabled={savingQuick || (!createContent.trim() && !createTitle.trim())}
                  onClick={() => void handleCreateSubmit()}
                  className="shrink-0 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  {savingQuick ? '保存中…' : '创建并编辑'}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 p-4">
              {sheet.mode === 'target' && (
                <div className="flex items-center gap-2">
                  <MemoTargetBadge target={sheet.target} snapshot={sheet.targetSnapshot} runnerName={runnerName} />
                  <span className="text-xs text-muted-foreground">共 {items.length} 条</span>
                </div>
              )}

              {sheet.mode === 'all' && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <div className="relative min-w-0 flex-1">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                      <input
                        type="search"
                        value={allQuery}
                        onChange={(e) => setAllQuery(e.target.value)}
                        placeholder="搜索全部备忘录…"
                        className="h-9 w-full rounded-lg border border-border bg-secondary/50 pr-3 pl-8 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-primary/60 focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      title="锁定备忘录保险库"
                      aria-label="锁定备忘录保险库"
                      onClick={() => void lockVault()}
                      className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-amber-500/35 bg-amber-500/10 text-xs text-amber-300 hover:bg-amber-500/20"
                    >
                      <Lock className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      title="数据安全与回收站"
                      aria-label="数据安全与回收站"
                      onClick={() => openSecuritySheet('vault')}
                      className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary/50 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <Shield className="size-3.5" />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      aria-pressed={allType === 'all'}
                      onClick={() => setAllType('all')}
                      className="h-7 rounded-lg border border-border px-2.5 text-xs text-muted-foreground aria-pressed:bg-primary/15 aria-pressed:text-primary"
                    >
                      全部
                    </button>
                    {(['session', 'project', 'runner', 'global'] as const).map((type) => (
                      <MemoTargetOption
                        key={type}
                        type={type}
                        selected={allType === type}
                        onSelect={() => setAllType(type)}
                      />
                    ))}
                    {(syncState === 'offline' || pendingOpsCount > 0) && (
                      <button
                        type="button"
                        onClick={() => void flushOutbox().then(() => syncDelta())}
                        className="ml-auto inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-1 text-[11px] text-amber-200"
                      >
                        <CloudOff className="size-3" />
                        {pendingOpsCount > 0 ? `待同步 ${pendingOpsCount}` : '离线'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="rounded-lg border border-border bg-secondary/35 p-2">
                <textarea
                  rows={2}
                  value={quickDraft}
                  onChange={(e) => setQuickDraft(e.target.value)}
                  onKeyDown={(e) => {
                    handleMemoSaveShortcut(e, handleQuickAdd)
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault()
                      void handleQuickAdd()
                    }
                  }}
                  placeholder="快速记一条 Markdown 备忘…（⌘/Ctrl+Enter 保存）"
                  className="w-full resize-none bg-transparent text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
                />
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-[10px] text-muted-foreground">支持 #标签 与 - [ ] 待办 · 弱网离线可用</span>
                  <button
                    type="button"
                    disabled={!quickDraft.trim() || savingQuick}
                    onClick={() => void handleQuickAdd()}
                    className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
                  >
                    <Plus className="size-3" />
                    添加
                  </button>
                </div>
              </div>

              {items.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-8 text-center text-xs text-muted-foreground">
                  <NotebookPen className="size-5 opacity-55" strokeWidth={1.5} />
                  <span>暂无备忘录，在上方快速记录一条吧</span>
                </div>
              ) : (
                <VirtualMemoList
                  items={items}
                  getKey={(item) => item.id}
                  renderItem={(item) => (
                    <div className="py-1">
                      <MemoCard
                        item={item}
                        showTarget={sheet.mode === 'all'}
                        runnerName={runnerName}
                        activeContext={activeContext}
                        onOpen={(entry) => void handleOpenEntry(entry)}
                        onOpenTab={openInTab}
                        onNavigateTarget={navigateAndClose}
                      />
                    </div>
                  )}
                />
              )}
            </div>
          )}
        </Sheet>
      )}
    </>
  )
}
