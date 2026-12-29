import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  deriveMemoTitle,
  memoTargetKey,
  type MemoItem,
  type MemoTarget,
  type MemoTargetSnapshot,
  type MemoTargetType,
} from '@aiveos/protocol'
import { ArrowLeft, Plus, Search, StickyNote } from 'lucide-react'
import { api } from '../../lib/api'
import { useMemoStore } from '../../lib/memos'
import Sheet from '../Sheet'
import { MemoCard } from './MemoCard'
import { MemoEditor, type TargetChoice } from './MemoEditor'
import { MemoTargetBadge, resolveMemoTargetLabel } from './memoUiUtils'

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
  onOpenMemoTab?: (item: MemoItem, split?: boolean) => void
  onNavigateTarget?: (item: MemoItem) => void
}) {
  const sheet = useMemoStore((s) => s.sheet)
  const closeSheet = useMemoStore((s) => s.closeSheet)
  const revision = useMemoStore((s) => s.revision)
  const createMemo = useMemoStore((s) => s.createMemo)
  const rememberMemos = useMemoStore((s) => s.rememberMemos)

  const [items, setItems] = useState<MemoItem[]>([])
  const [loading, setLoading] = useState(false)
  const [editingMemo, setEditingMemo] = useState<MemoItem | null>(null)
  const [quickDraft, setQuickDraft] = useState('')
  const [savingQuick, setSavingQuick] = useState(false)

  // Filters for `all` mode (mobile)
  const [allType, setAllType] = useState<MemoTargetType | 'all'>('all')
  const [allQuery, setAllQuery] = useState('')

  // Creation state for `create` mode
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

  // Reset local state when sheet request changes
  useEffect(() => {
    if (!sheet) {
      setEditingMemo(null)
      setQuickDraft('')
      setCreateTitle('')
      setCreateContent('')
      setCreateChoiceIdx(0)
      return
    }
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
  }, [sheet])

  // Fetch data for current sheet mode
  useEffect(() => {
    if (!sheet || revision < 0) return
    const controller = new AbortController()
    if (sheet.mode === 'memo') {
      setLoading(!sheet.initialMemo)
      void api
        .memo(sheet.memoId, controller.signal)
        .then(({ memo }) => {
          if (!controller.signal.aborted) {
            setEditingMemo(memo)
            rememberMemos([memo])
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
      return () => controller.abort()
    }
    if (sheet.mode === 'target') {
      const targetKey = memoTargetKey(sheet.target)
      setLoading(true)
      void api
        .memos({ targetKey, limit: 100 }, controller.signal)
        .then(({ data }) => {
          if (!controller.signal.aborted) {
            setItems(data)
            rememberMemos(data)
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
      return () => controller.abort()
    }
    if (sheet.mode === 'all') {
      setLoading(true)
      void api
        .memos(
          {
            type: allType === 'all' ? undefined : allType,
            q: allQuery.trim() || undefined,
            limit: 100,
          },
          controller.signal,
        )
        .then(({ data }) => {
          if (!controller.signal.aborted) {
            setItems(data)
            rememberMemos(data)
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
      return () => controller.abort()
    }
    return () => controller.abort()
  }, [sheet, revision, allType, allQuery, rememberMemos])

  const handleQuickAdd = useCallback(async () => {
    const trimmed = quickDraft.trim()
    if (!trimmed || savingQuick || !sheet) return
    const target: MemoTarget = sheet.mode === 'target' ? sheet.target : { type: 'global' }
    const snapshot = sheet.mode === 'target' ? sheet.targetSnapshot : undefined
    setSavingQuick(true)
    try {
      const created = await createMemo({ target, targetSnapshot: snapshot, content: trimmed })
      setQuickDraft('')
      setItems((prev) => [created, ...prev])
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

  if (!sheet) return null

  const openInTab = onOpenMemoTab
    ? (item: MemoItem, split?: boolean) => {
        onOpenMemoTab(item, split)
        closeSheet()
      }
    : undefined

  const navigateAndClose = onNavigateTarget
    ? (item: MemoItem) => {
        onNavigateTarget(item)
        closeSheet()
      }
    : undefined

  const title = editingMemo
    ? deriveMemoTitle(editingMemo.content, editingMemo.title)
    : sheet.mode === 'target'
      ? `备忘录 · ${resolveMemoTargetLabel(sheet.target, sheet.targetSnapshot, runnerName)}`
      : sheet.mode === 'create'
        ? '新建备忘录'
        : sheet.mode === 'all'
          ? '全部备忘录'
          : '备忘录'

  return (
    <Sheet title={title} closeLabel="关闭" wide={Boolean(editingMemo && desktop)} onClose={closeSheet}>
      {editingMemo ? (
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
              onSaved={(updated) => {
                setEditingMemo(updated)
                setItems((prev) => prev.map((m) => (m.id === updated.id ? updated : m)))
              }}
              onDeleted={(id) => {
                setItems((prev) => prev.filter((m) => m.id !== id))
                if (sheet.mode === 'memo' || sheet.mode === 'create') closeSheet()
                else setEditingMemo(null)
              }}
              onOpenInTab={openInTab}
              onNavigateTarget={navigateAndClose}
            />
          </div>
        </div>
      ) : sheet.mode === 'create' ? (
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">关联到：</span>
            <div className="flex flex-wrap gap-1.5">
              {createChoices.map((choice, idx) => (
                <button
                  key={memoTargetKey(choice.target)}
                  type="button"
                  onClick={() => setCreateChoiceIdx(idx)}
                  className={`rounded-md border px-2 py-1 text-xs transition-colors ${
                    createChoiceIdx === idx
                      ? 'border-primary bg-primary/15 font-medium text-foreground'
                      : 'border-border bg-secondary/50 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          </div>
          <input
            type="text"
            value={createTitle}
            onChange={(e) => setCreateTitle(e.target.value)}
            placeholder="可选标题（默认取正文首行）"
            className="w-full rounded-lg border border-border bg-secondary/40 px-3 py-2 text-sm font-medium text-foreground placeholder:text-muted-foreground/60 focus:border-primary/60 focus:outline-none"
          />
          <textarea
            // biome-ignore lint/a11y/noAutofocus: explicit user action opened the create memo dialog
            autoFocus
            rows={8}
            value={createContent}
            onChange={(e) => setCreateContent(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault()
                void handleCreateSubmit()
              }
            }}
            placeholder="使用 Markdown 编写备忘，支持 #标签、- [ ] 待办、代码块…"
            className="w-full resize-y rounded-lg border border-border bg-secondary/40 p-3 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/60 focus:border-primary/60 focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">支持 Markdown (.md) · ⌘/Ctrl + Enter 快速保存</span>
            <button
              type="button"
              disabled={savingQuick || (!createContent.trim() && !createTitle.trim())}
              onClick={() => void handleCreateSubmit()}
              className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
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
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={allQuery}
                  onChange={(e) => setAllQuery(e.target.value)}
                  placeholder="搜索全部备忘录…"
                  className="h-9 w-full rounded-lg border border-border bg-secondary/50 pr-3 pl-8 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-primary/60 focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    ['all', '全部'],
                    ['session', '会话'],
                    ['project', '项目'],
                    ['runner', '机器'],
                    ['global', '全局'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setAllType(value)}
                    className={`rounded-md px-2 py-1 text-xs transition-colors ${
                      allType === value
                        ? 'bg-primary/15 font-medium text-primary'
                        : 'bg-secondary/50 text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Quick Flomo-style inline capture */}
          <div className="rounded-lg border border-border bg-secondary/35 p-2">
            <textarea
              rows={2}
              value={quickDraft}
              onChange={(e) => setQuickDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void handleQuickAdd()
                }
              }}
              placeholder="快速记一条 Markdown 备忘…（⌘/Ctrl+Enter 保存）"
              className="w-full resize-none bg-transparent text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
            />
            <div className="mt-1 flex items-center justify-between">
              <span className="text-[10px] text-muted-foreground">支持 #标签 与 - [ ] 待办</span>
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

          {loading && items.length === 0 ? (
            <p className="py-8 text-center text-xs text-muted-foreground">正在加载备忘录…</p>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center text-xs text-muted-foreground">
              <StickyNote className="size-5 opacity-55" strokeWidth={1.5} />
              <span>暂无备忘录，在上方快速记录一条吧</span>
            </div>
          ) : (
            <div className="space-y-2">
              {items.map((item) => (
                <MemoCard
                  key={item.id}
                  item={item}
                  showTarget={sheet.mode === 'all'}
                  runnerName={runnerName}
                  activeContext={activeContext}
                  onOpen={(entry) => setEditingMemo(entry)}
                  onOpenTab={openInTab}
                  onNavigateTarget={navigateAndClose}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  )
}
