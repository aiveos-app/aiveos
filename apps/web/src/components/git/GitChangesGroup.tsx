import { ArrowUp, Ellipsis, GitCommitHorizontal, Minus, Plus, Sparkles } from 'lucide-react'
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
    <section className="pb-2">
      <div className="flex items-center gap-1 px-3 py-1">
        <span className={gitLabel}>
          {ready ? '已暂存' : '待处理'} · {items.length}
        </span>
        {!ready && !selecting && (
          <button type="button" className={gitBtn + ' ml-auto'} disabled={busy} onClick={() => onSetSelected([])}>
            多选
          </button>
        )}
        {(!selecting || !ready) && (
          <button
            type="button"
            className={gitBtn + (ready || selecting ? ' ml-auto' : '')}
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
        const code = file.untracked ? 'U' : ready ? file.index : file.working
        const partial = file.staged && file.unstaged
        return (
          <div
            key={file.path}
            className="mx-1 flex items-center rounded-lg px-1 hover:bg-secondary/60 focus-within:bg-secondary/60"
          >
            {!ready && selecting && (
              <label className="grid size-11 shrink-0 place-items-center md:size-7">
                <input
                  aria-label={'选择 ' + file.path}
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
              className="flex min-h-12 min-w-0 flex-1 items-center gap-1.5 px-1 py-1.5 text-left"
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
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium md:text-[13px]">{file.path.slice(i + 1)}</span>
                {(i >= 0 || partial) && (
                  <span className="block truncate text-xs text-muted-foreground md:text-[11px]">
                    {partial && <span className="mr-1 text-amber-600 dark:text-amber-400">部分暂存</span>}
                    {file.path.slice(0, i + 1)}
                  </span>
                )}
              </span>
              <span
                className={
                  'shrink-0 text-xs ' +
                  (code === 'D'
                    ? 'text-destructive'
                    : code === 'M'
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-success')
                }
              >
                {file.untracked ? '未跟踪' : (STATUS_LABELS[code] ?? code)}
              </span>
            </button>
            {!selecting && (
              <button
                type="button"
                className={gitIcon}
                disabled={busy}
                aria-label={(ready ? '取消暂存 ' : '暂存 ') + file.path}
                title={ready ? '取消暂存' : '暂存'}
                onClick={() => (ready ? onUnstage(unstagePaths(file)) : onStage([file.path]))}
              >
                {ready ? <Minus className="size-4" /> : <Plus className="size-4" />}
              </button>
            )}
            {!ready && !selecting && (
              <DropdownMenu>
                <DropdownMenuTrigger aria-label={file.path + ' 更多操作'} className={gitIcon} disabled={busy}>
                  <Ellipsis className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem className="min-h-11 text-destructive" onSelect={() => onDiscard(file)}>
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

export function GitCommitFooter({
  status,
  staged,
  working,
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
  onPush,
}: {
  status: GitStatusResponse
  staged: GitFileStatus[]
  working: GitFileStatus[]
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
  onPush: () => void
}) {
  if (selecting) {
    return (
      <div className="shrink-0 space-y-2 border-t border-border bg-card p-3">
        <p className={gitLabel} role="status">
          已选 {selected.length} 个文件，所选改动尚未暂存
        </p>
        <div className="flex items-center gap-2">
          <button type="button" className={gitBtn} disabled={busy} onClick={() => onSetSelected()}>
            取消
          </button>
          <button
            type="button"
            className={gitPrimary + ' flex-1'}
            disabled={busy || loading || !selected.length}
            onClick={onStageSelected}
          >
            暂存选中 ({selected.length})
          </button>
        </div>
      </div>
    )
  }

  const stagedPaths = staged.map((f) => f.path + (f.unstaged ? '（部分）' : '')).join('、')

  return (
    <div className="shrink-0 space-y-2 border-t border-border bg-card p-3">
      {staged.length > 0 && (
        <p className="truncate text-xs text-muted-foreground" title={stagedPaths}>
          将提交 {staged.length} 个文件 · {stagedPaths}
        </p>
      )}
      {suggestion && (
        <div className="flex items-center gap-1 rounded-lg bg-secondary px-2 text-xs">
          <button
            type="button"
            className={gitBtn + ' min-w-0 flex-1 text-primary'}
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
        className={gitField + ' block resize-none'}
        disabled={busy}
        rows={2}
        placeholder="提交信息"
        value={message}
        onChange={(e) => onEditMessage(e.target.value)}
      />
      <div className="flex items-center gap-1">
        <button
          type="button"
          className={gitPrimary + ' flex-1'}
          disabled={busy || loading || !message.trim() || !staged.length}
          onClick={onCommit}
        >
          <GitCommitHorizontal className="size-4" />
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
          <Sparkles className="size-4" />
        </button>
      </div>
      {!staged.length && working.length > 0 && <p className={gitLabel}>点击文件旁的 ＋ 暂存，或选择多个文件。</p>}
      {status.upstream && (
        <button
          type="button"
          className={gitBtn + ' w-full border border-border'}
          disabled={busy || !status.ahead}
          onClick={onPush}
        >
          <ArrowUp className="size-4" />
          推送 {status.ahead} 到 <span className="truncate">{status.upstream}</span>
        </button>
      )}
    </div>
  )
}
