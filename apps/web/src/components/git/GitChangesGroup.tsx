import { Check, Ellipsis, Minus, Plus, Sparkles } from 'lucide-react'
import type { GitFileStatus, GitStatusResponse } from '@aiveos/protocol'
import type { GitRange, GitSelection } from '../../lib/gitReview'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { gitBtn, gitField, gitIcon, gitLabel, gitPrimary, unstagePaths } from './gitStyles'

const STATUS_LABELS: Record<string, string> = {
  M: '修改',
  A: '新增',
  D: '删除',
  R: '重命名',
  C: '复制',
  U: '冲突',
  T: '类型变化',
}

function statusColor(code: string, untracked: boolean): string {
  if (code === 'D') return 'text-destructive'
  if (code === 'M') return 'text-amber-600 dark:text-amber-400'
  if (code === 'R' || code === 'C') return 'text-sky-600 dark:text-sky-400'
  return untracked ? 'text-success' : 'text-success'
}

export function GitChangesGroup({
  items,
  range,
  repo,
  root,
  threadId,
  busy,
  selecting,
  selected,
  onSetSelected,
  onOpenDiff,
  onStage,
  onUnstage,
  onDiscard,
}: {
  items: GitFileStatus[]
  range: GitRange
  repo: string
  root: string
  threadId?: string
  busy: boolean
  selecting: boolean
  selected: string[]
  onSetSelected: (paths?: string[]) => void
  onOpenDiff: (path: string, directory: boolean, git: GitSelection) => void
  onStage: (paths: string[]) => void
  onUnstage: (paths: string[]) => void
  onDiscard: (file: GitFileStatus) => void
}) {
  const ready = range === 'staged'
  if (!items.length) return null
  return (
    <section className="pb-1">
      <div className="flex items-center gap-1 px-2 py-0.5">
        <span className={gitLabel}>
          {ready ? '已暂存' : '待处理'} · {items.length}
        </span>
        {!ready && !selecting && (
          <button type="button" className={`${gitBtn} ml-auto`} disabled={busy} onClick={() => onSetSelected([])}>
            多选
          </button>
        )}
        {(!selecting || !ready) && (
          <button
            type="button"
            className={`${gitBtn}${ready || selecting ? ' ml-auto' : ''}`}
            disabled={busy}
            onClick={() =>
              selecting
                ? onSetSelected(selected.length === items.length ? [] : items.map((f) => f.path))
                : ready
                  ? onUnstage(items.flatMap(unstagePaths))
                  : onStage(items.map((f) => f.path))
            }
          >
            {selecting ? (selected.length === items.length ? '清空选择' : '全选') : ready ? '全部取消暂存' : '全部暂存'}
          </button>
        )}
      </div>
      {items.map((file) => {
        const i = file.path.lastIndexOf('/')
        const fileName = file.path.slice(i + 1)
        const dirPath = i >= 0 ? file.path.slice(0, i) : ''
        const code = file.untracked ? 'U' : ready ? file.index : file.working
        const partial = file.staged && file.unstaged
        const statusWord = file.untracked ? '未跟踪' : (STATUS_LABELS[code] ?? code)
        const accessibleName = `${fileName}${partial ? ' 部分暂存' : ''} ${statusWord}`
        return (
          <div
            key={file.path}
            className="group mx-1 flex items-center rounded-md px-1 hover:bg-secondary/60 focus-within:bg-secondary/60"
          >
            {!ready && selecting && (
              <label className="grid size-11 shrink-0 place-items-center md:size-6">
                <input
                  aria-label={`选择 ${file.path}`}
                  disabled={busy}
                  type="checkbox"
                  className="size-4 md:size-3.5"
                  checked={selected.includes(file.path)}
                  onChange={(e) =>
                    onSetSelected(e.target.checked ? [...selected, file.path] : selected.filter((p) => p !== file.path))
                  }
                />
              </label>
            )}
            <button
              type="button"
              title={file.path}
              aria-label={accessibleName}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 px-1 py-1 text-left md:h-[26px] md:min-h-0 md:py-0"
              onClick={() =>
                onOpenDiff(file.fullPath, false, {
                  repo,
                  cwd: root,
                  threadId,
                  range,
                  relative: file.path,
                  renamedFrom: file.index === 'R' ? file.origPath : undefined,
                  untracked: file.untracked,
                  deleted: code === 'D',
                })
              }
            >
              <span className="truncate text-sm font-medium text-foreground md:text-[12px] md:font-normal">
                {fileName}
              </span>
              {dirPath && (
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground/80 md:text-[11px]">
                  {dirPath}
                </span>
              )}
              {!dirPath && <span className="flex-1" />}
              {partial && (
                <span className="shrink-0 rounded bg-amber-500/15 px-1 text-[10px] text-amber-600 dark:text-amber-400">
                  部分
                </span>
              )}
              <span
                className={`shrink-0 font-mono text-[11px] font-semibold ${statusColor(code, file.untracked)}`}
                aria-hidden="true"
              >
                {code}
              </span>
            </button>
            {!selecting && (
              <button
                type="button"
                className={`${gitIcon} md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100`}
                disabled={busy}
                aria-label={`${ready ? '取消暂存 ' : '暂存 '}${file.path}`}
                title={ready ? '取消暂存' : '暂存'}
                onClick={() => (ready ? onUnstage(unstagePaths(file)) : onStage([file.path]))}
              >
                {ready ? <Minus className="size-3.5" /> : <Plus className="size-3.5" />}
              </button>
            )}
            {!ready && !selecting && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={`${file.path} 更多操作`}
                  className={`${gitIcon} md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100`}
                  disabled={busy}
                >
                  <Ellipsis className="size-3.5" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem className="min-h-10 text-destructive md:min-h-7" onSelect={() => onDiscard(file)}>
                    {file.untracked ? '永久删除文件' : '放弃未暂存修改'}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )
      })}
    </section>
  )
}

export function GitCommitBox({
  status,
  staged,
  selecting,
  selected,
  busy,
  loading,
  message,
  suggestion,
  onSetSelected,
  onStageSelected,
  onEditMessage,
  onApplySuggestion,
  onDismissSuggestion,
  onCommit,
  onAskAgent,
}: {
  status: GitStatusResponse
  staged: GitFileStatus[]
  selecting: boolean
  selected: string[]
  busy: boolean
  loading: boolean
  message: string
  suggestion?: string | null
  onSetSelected: (paths?: string[]) => void
  onStageSelected: () => void
  onEditMessage: (value: string) => void
  onApplySuggestion: () => void
  onDismissSuggestion: () => void
  onCommit: () => void
  onAskAgent: () => void
}) {
  if (selecting) {
    return (
      <div className="shrink-0 space-y-1.5 border-b border-border/70 px-2 py-1.5">
        <p className={gitLabel} role="status">
          已选 {selected.length} 个文件，所选改动尚未暂存
        </p>
        <div className="flex items-center gap-1.5">
          <button type="button" className={gitBtn} disabled={busy} onClick={() => onSetSelected()}>
            取消
          </button>
          <button
            type="button"
            className={`${gitPrimary} flex-1`}
            disabled={busy || loading || !selected.length}
            onClick={onStageSelected}
          >
            暂存选中 ({selected.length})
          </button>
        </div>
      </div>
    )
  }

  const branchLabel = status.branch || 'HEAD'
  const canCommit = !busy && !loading && Boolean(message.trim()) && staged.length > 0

  return (
    <div className="shrink-0 space-y-1.5 px-2 py-1.5">
      {suggestion && (
        <div className="flex items-center gap-1 rounded-md bg-secondary/70 px-1.5 py-0.5 text-xs">
          <button
            type="button"
            className={`${gitBtn} min-w-0 flex-1 justify-start text-primary`}
            disabled={busy || loading}
            title={suggestion}
            onClick={onApplySuggestion}
          >
            <span className="truncate">采用建议 · {suggestion}</span>
          </button>
          <button type="button" className={gitBtn} onClick={onDismissSuggestion}>
            忽略
          </button>
        </div>
      )}
      <textarea
        aria-label="提交信息"
        className={`${gitField} block resize-none leading-snug`}
        disabled={busy}
        rows={2}
        placeholder={`消息 (Ctrl+Enter 在 "${branchLabel}" 提交)`}
        value={message}
        onChange={(e) => onEditMessage(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && canCommit) {
            e.preventDefault()
            onCommit()
          }
        }}
      />
      <div className="flex items-center gap-1">
        <button
          type="button"
          className={`${gitPrimary} flex-1`}
          disabled={!canCommit}
          title={staged.length ? `提交 ${staged.length} 个已暂存文件` : '请先点击文件旁的 + 暂存改动'}
          onClick={onCommit}
        >
          <Check className="size-3.5" />
          提交已暂存 ({staged.length})
        </button>
        <button
          type="button"
          className={gitIcon}
          disabled={busy || !staged.length}
          aria-label="请 Agent 拟提交信息"
          title="请 Agent 拟提交信息"
          onClick={onAskAgent}
        >
          <Sparkles className="size-3.5" />
        </button>
      </div>
    </div>
  )
}
