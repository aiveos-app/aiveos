import type { MemoItem } from '@aiveos/protocol'
import {
  AlertTriangle,
  Bold,
  Check,
  CheckSquare,
  Code,
  Columns2,
  Copy,
  Download,
  Eye,
  FileCode2,
  Hash,
  Heading2,
  Italic,
  Link2,
  List,
  ListTree,
  Pin,
  Quote,
  Sparkles,
  Table,
  Trash2,
} from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import type { HeadingOutlineItem } from './MemoFloatingMenus'

export type MemoEditorMode = 'live' | 'source' | 'split' | 'preview'

const TOOL_BTN =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground'

export function MemoEditorToolbar({
  effectiveMode,
  allowSplitMode,
  saveState,
  saveError,
  outline,
  copiedNotice,
  onSelectMode,
  onInsertLinePrefix,
  onToggleWrap,
  onInsertSnippet,
  onScrollToLine,
  onCopyMarkdown,
  onExportMarkdown,
}: {
  effectiveMode: MemoEditorMode
  allowSplitMode: boolean
  saveState: 'idle' | 'saving' | 'saved' | 'error'
  saveError: string | null
  outline: HeadingOutlineItem[]
  copiedNotice: boolean
  onSelectMode: (mode: MemoEditorMode) => void
  onInsertLinePrefix: (prefix: string) => void
  onToggleWrap: (marker: string, fallbackText?: string) => void
  onInsertSnippet: (before: string, after?: string, fallbackText?: string) => void
  onScrollToLine: (line: number) => void
  onCopyMarkdown: () => void
  onExportMarkdown: () => void
}) {
  const status = saveState === 'saving' ? '保存中…' : saveState === 'saved' ? '已保存' : (saveError ?? '保存失败')
  return (
    <div className="@container flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/70 px-2 py-1.5">
      <div
        role="tablist"
        aria-label="编辑模式"
        className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-secondary/50 p-0.5"
      >
        {(
          [
            { id: 'live', label: '实时', icon: Sparkles, title: 'Obsidian 风格实时渲染编辑' },
            { id: 'source', label: '源码', icon: FileCode2, title: '原始 Markdown 源码' },
            ...(allowSplitMode ? [{ id: 'split', label: '分栏', icon: Columns2, title: '左右对照分栏预览' }] : []),
            { id: 'preview', label: '预览', icon: Eye, title: '渲染预览（支持 Mermaid / 表格）' },
          ] as const
        ).map((entry) => {
          const Icon = entry.icon
          const active = effectiveMode === entry.id
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-label={entry.label}
              aria-selected={active}
              title={entry.title}
              onClick={() => onSelectMode(entry.id as MemoEditorMode)}
              className={`inline-flex h-6 items-center justify-center gap-1 rounded px-1 text-[11px] leading-none transition-colors @min-[13rem]:px-1.5 @min-[25rem]:px-2 ${
                active
                  ? 'bg-raised font-medium text-foreground shadow-xs'
                  : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground'
              }`}
            >
              <Icon className="size-3 shrink-0 @min-[19rem]:hidden @min-[25rem]:block" strokeWidth={1.7} />
              <span className="hidden @min-[19rem]:inline">{entry.label}</span>
            </button>
          )
        })}
      </div>

      {effectiveMode !== 'preview' && (
        <div
          role="toolbar"
          aria-label="正文格式"
          className="order-last flex min-w-0 basis-full items-center gap-0.5 overflow-x-auto border-border/70 @min-[41rem]:order-none @min-[41rem]:basis-auto @min-[41rem]:border-l @min-[41rem]:pl-2 @max-[41rem]:*:h-7 @max-[41rem]:*:max-w-12 @max-[41rem]:*:grow"
        >
          <button
            type="button"
            title="二级标题 (##)"
            aria-label="二级标题"
            onClick={() => onInsertLinePrefix('## ')}
            className={TOOL_BTN}
          >
            <Heading2 className="size-3.5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            title="粗体 (⌘/Ctrl+B)"
            aria-label="粗体"
            onClick={() => onToggleWrap('**', '粗体')}
            className={TOOL_BTN}
          >
            <Bold className="size-3.5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            title="斜体 (⌘/Ctrl+I)"
            aria-label="斜体"
            onClick={() => onToggleWrap('*', '斜体')}
            className={TOOL_BTN}
          >
            <Italic className="size-3.5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            title="待办清单 (- [ ])"
            aria-label="待办清单"
            onClick={() => onInsertSnippet('\n- [ ] ', '', '待办事项')}
            className={TOOL_BTN}
          >
            <CheckSquare className="size-3.5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            title="无序列表 (-)"
            aria-label="无序列表"
            onClick={() => onInsertLinePrefix('- ')}
            className={TOOL_BTN}
          >
            <List className="size-3.5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            title="引用块 (>)"
            aria-label="引用块"
            onClick={() => onInsertLinePrefix('> ')}
            className={TOOL_BTN}
          >
            <Quote className="size-3.5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            title="代码块"
            aria-label="代码块"
            onClick={() => onInsertSnippet('\n```ts\n', '\n```\n', '')}
            className={TOOL_BTN}
          >
            <Code className="size-3.5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            title="插入链接 (⌘/Ctrl+K)"
            aria-label="插入链接"
            onClick={() => onInsertSnippet('[', '](https://)', '链接文字')}
            className={TOOL_BTN}
          >
            <Link2 className="size-3.5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            title="插入表格"
            aria-label="插入表格"
            onClick={() => onInsertSnippet('\n| 列 1 | 列 2 |\n| --- | --- |\n| ', ' | |\n', '内容')}
            className={TOOL_BTN}
          >
            <Table className="size-3.5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            title="插入标签 (#tag)"
            aria-label="插入标签"
            onClick={() => onInsertSnippet('#', ' ', 'tag')}
            className={TOOL_BTN}
          >
            <Hash className="size-3.5" strokeWidth={1.8} />
          </button>
        </div>
      )}

      <div className="flex min-w-0 flex-1 items-center justify-end-safe overflow-x-auto @min-[13rem]:gap-1">
        {saveState !== 'idle' && (
          <span
            role="status"
            title={status}
            className="inline-flex min-w-1.5 items-center gap-1 text-[10px] text-muted-foreground"
          >
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full ${
                saveState === 'saving'
                  ? 'bg-amber-400 motion-safe:animate-pulse'
                  : saveState === 'error'
                    ? 'bg-destructive'
                    : 'bg-emerald-400/80'
              }`}
            />
            <span className="truncate @max-[17rem]:sr-only">{status}</span>
          </span>
        )}
        {outline.length > 0 && effectiveMode !== 'preview' && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button type="button" title="文档大纲" aria-label="文档大纲" className={TOOL_BTN}>
                <ListTree className="size-3.5" strokeWidth={1.7} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-72 min-w-52 overflow-y-auto rounded-lg">
              {outline.map((heading) => (
                <DropdownMenuItem
                  key={`${heading.line}-${heading.text}`}
                  className="text-xs"
                  style={{ paddingLeft: `${8 + (heading.level - 1) * 10}px` }}
                  onSelect={() => onScrollToLine(heading.line)}
                >
                  <span className="truncate">{heading.text}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <button
          type="button"
          title={copiedNotice ? '已复制全文' : '复制 Markdown'}
          aria-label="复制 Markdown"
          onClick={onCopyMarkdown}
          className={TOOL_BTN}
        >
          {copiedNotice ? (
            <Check className="size-3.5 text-success" strokeWidth={2} />
          ) : (
            <Copy className="size-3.5" strokeWidth={1.7} />
          )}
        </button>
        <button
          type="button"
          title="导出 .md 文件"
          aria-label="导出 .md 文件"
          onClick={onExportMarkdown}
          className={TOOL_BTN}
        >
          <Download className="size-3.5" strokeWidth={1.7} />
        </button>
      </div>
    </div>
  )
}

export function MemoEditorFooter({
  memo,
  contentLength,
  canOpenInTab,
  onTogglePin,
  onOpenInTab,
  onRequestDelete,
}: {
  memo: MemoItem
  contentLength: number
  canOpenInTab: boolean
  onTogglePin: () => void
  onOpenInTab?: () => void
  onRequestDelete: () => void
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-card/35 px-3 py-1.5 text-[11px] text-muted-foreground">
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          title={memo.pinned ? '取消置顶' : '置顶'}
          aria-label={memo.pinned ? '取消置顶' : '置顶'}
          onClick={onTogglePin}
          className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] leading-none transition-colors ${
            memo.pinned
              ? 'bg-primary/15 text-primary hover:bg-primary/25'
              : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
          }`}
        >
          <Pin className="size-3.5" strokeWidth={1.8} />
          <span className="hidden sm:inline">{memo.pinned ? '已置顶' : '置顶'}</span>
        </button>
        {canOpenInTab && onOpenInTab && (
          <button
            type="button"
            title="在主工作区分屏打开"
            aria-label="在主工作区分屏打开"
            onClick={onOpenInTab}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <Columns2 className="size-3.5" strokeWidth={1.7} />
          </button>
        )}
        <button
          type="button"
          title="删除备忘录"
          aria-label="删除备忘录"
          onClick={onRequestDelete}
          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
        >
          <Trash2 className="size-3.5" strokeWidth={1.7} />
        </button>
      </div>
      <div className="flex items-center gap-2.5 text-[10px] tabular-nums">
        <span className="hidden text-muted-foreground/70 md:inline">输入 / 插入块</span>
        <span>{contentLength} 字</span>
        <span className="hidden sm:inline">Markdown (.md)</span>
      </div>
    </div>
  )
}

export function MemoEditorBanners({
  conflictMemo,
  onAcceptServerVersion,
  onForceOverwrite,
  onSaveConflictCopy,
}: {
  conflictMemo: MemoItem | null
  onAcceptServerVersion: (serverMemo: MemoItem) => void
  onForceOverwrite: () => void
  onSaveConflictCopy: () => void
}) {
  if (!conflictMemo) return null
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-4 py-2 text-xs text-amber-200"
    >
      <span className="inline-flex items-center gap-1.5">
        <AlertTriangle className="size-3.5 shrink-0 text-amber-400" />
        当前草稿与服务端版本（v{conflictMemo.version}）不一致，请选择处理方式：
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => onAcceptServerVersion(conflictMemo)}
          className="rounded-md border border-border bg-background/80 px-2 py-1 text-[11px] font-medium text-foreground hover:bg-secondary"
        >
          加载最新版本
        </button>
        <button
          type="button"
          onClick={onForceOverwrite}
          className="rounded-md bg-amber-500/25 px-2 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/35"
        >
          覆盖服务端
        </button>
        <button
          type="button"
          onClick={onSaveConflictCopy}
          className="rounded-md border border-border bg-background/80 px-2 py-1 text-[11px] font-medium text-foreground hover:bg-secondary"
        >
          另存为副本
        </button>
      </div>
    </div>
  )
}
