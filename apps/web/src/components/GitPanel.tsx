import { useCallback, useEffect, useState } from 'react'
import type { GitBranchesResponse, GitFileStatus, GitStatusResponse, GitWorktree } from '@aiveos/protocol'
import {
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  LoaderCircle,
  MessageSquarePlus,
  Minus,
  Plus,
  RefreshCw,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react'
import { useRunnerApi } from '../lib/api'

interface GitPanelProps {
  root: string
  onOpenDiff: (path: string | undefined, directory?: boolean) => void
  onOpenFile?: (path: string, name: string) => void
  onCreateSessionInDir?: (cwd: string) => void
}

function statusBadge(file: GitFileStatus): { label: string; color: string } {
  if (file.untracked) return { label: 'U', color: 'text-success' }
  const code = file.staged ? file.index : file.working
  if (code === 'A') return { label: 'A', color: 'text-success' }
  if (code === 'D') return { label: 'D', color: 'text-destructive' }
  if (code === 'R') return { label: 'R', color: 'text-primary' }
  return { label: code === ' ' ? 'M' : code, color: 'text-amber-500' }
}

export default function GitPanel({ root, onOpenDiff, onOpenFile, onCreateSessionInDir }: GitPanelProps) {
  const api = useRunnerApi()
  const [section, setSection] = useState<'changes' | 'worktrees'>('changes')
  const [status, setStatus] = useState<GitStatusResponse | null>(null)
  const [branches, setBranches] = useState<GitBranchesResponse | null>(null)
  const [worktrees, setWorktrees] = useState<GitWorktree[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [commitMessage, setCommitMessage] = useState('')
  const [newBranchName, setNewBranchName] = useState('')
  const [showNewBranch, setShowNewBranch] = useState(false)
  const [wtBranch, setWtBranch] = useState('')
  const [wtPath, setWtPath] = useState('')

  const refresh = useCallback(async () => {
    if (!root) return
    setLoading(true)
    setError(null)
    try {
      const nextStatus = await api.gitStatus(root)
      setStatus(nextStatus)
      if (nextStatus.isRepo) {
        const [br, wt] = await Promise.all([
          api.gitBranches(root).catch(() => null),
          api.gitWorktrees(root).catch(() => null),
        ])
        if (br) setBranches(br)
        if (wt) setWorktrees(wt.worktrees)
      } else {
        setBranches(null)
        setWorktrees([])
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '读取 Git 状态失败'
      setError(
        msg === 'path_not_allowed' || msg === 'not_found'
          ? '当前执行机版本尚未支持 Git 面板，请先在「设置 → 更新」升级该执行机。'
          : msg,
      )
    } finally {
      setLoading(false)
    }
  }, [api, root])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const runAction = useCallback(
    async (label: string, fn: () => Promise<void>, successMessage?: string) => {
      setBusy(label)
      setError(null)
      setNotice(null)
      try {
        await fn()
        if (successMessage) setNotice(successMessage)
        await refresh()
      } catch (err) {
        setError(err instanceof Error ? err.message : `${label}失败`)
      } finally {
        setBusy(null)
      }
    },
    [refresh],
  )

  if (!root) {
    return <div className="p-3 text-xs text-muted-foreground">请先选择工作目录</div>
  }

  if (loading && !status) {
    return (
      <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
        <LoaderCircle className="size-3.5 animate-spin" />
        加载 Git 状态…
      </div>
    )
  }

  if (status && !status.isRepo) {
    return <div className="p-3 text-xs text-muted-foreground">当前目录不是 Git 仓库。</div>
  }

  const stagedFiles = status?.files.filter((f) => f.staged) ?? []
  const unstagedFiles = status?.files.filter((f) => f.unstaged || f.untracked) ?? []

  return (
    <div className="flex h-full min-h-0 flex-col text-xs">
      {/* Header: Branch + Refresh */}
      <div className="flex items-center gap-1.5 border-b border-border px-2.5 py-2">
        <GitBranch className="size-3.5 shrink-0 text-primary" />
        {branches && branches.branches.length > 0 ? (
          <select
            aria-label="切换分支"
            value={branches.current ?? ''}
            disabled={Boolean(busy)}
            onChange={(e) => {
              const target = e.target.value
              if (target && target !== branches.current) {
                void runAction(
                  '切换分支',
                  () => api.gitCheckout(root, target).then(() => undefined),
                  `已切换到 ${target}`,
                )
              }
            }}
            className="min-w-0 flex-1 truncate rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground"
          >
            {branches.branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        ) : (
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{status?.branch ?? 'HEAD'}</span>
        )}
        {status?.ahead || status?.behind ? (
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
            {status.ahead > 0 ? `↑${status.ahead}` : ''}
            {status.behind > 0 ? `↓${status.behind}` : ''}
          </span>
        ) : null}
        <button
          type="button"
          title="新建分支"
          onClick={() => setShowNewBranch((v) => !v)}
          className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <Plus className="size-3.5" />
        </button>
        <button
          type="button"
          title="刷新 Git 状态"
          disabled={loading || Boolean(busy)}
          onClick={() => void refresh()}
          className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40"
        >
          <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {showNewBranch && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!newBranchName.trim()) return
            const name = newBranchName.trim()
            setShowNewBranch(false)
            setNewBranchName('')
            void runAction(
              '创建分支',
              () => api.gitCheckout(root, name, true).then(() => undefined),
              `已创建并切换到 ${name}`,
            )
          }}
          className="flex items-center gap-1 border-b border-border bg-secondary/40 px-2.5 py-1.5"
        >
          <input
            value={newBranchName}
            onChange={(e) => setNewBranchName(e.target.value)}
            placeholder="新分支名…"
            className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-0.5 text-xs outline-none focus:border-primary"
          />
          <button
            type="submit"
            disabled={!newBranchName.trim() || Boolean(busy)}
            className="rounded bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground disabled:opacity-40"
          >
            创建
          </button>
        </form>
      )}

      {/* Sub-tabs: Changes vs Worktrees */}
      <div className="flex border-b border-border px-2 pt-1.5 text-[11px]">
        <button
          type="button"
          onClick={() => setSection('changes')}
          className={`border-b-2 px-2.5 pb-1.5 font-medium transition-colors ${
            section === 'changes'
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          改动 ({status?.files.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setSection('worktrees')}
          className={`border-b-2 px-2.5 pb-1.5 font-medium transition-colors ${
            section === 'worktrees'
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          Worktree ({worktrees.length})
        </button>
      </div>

      {error && (
        <div className="border-b border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
          {error}
        </div>
      )}
      {notice && (
        <div className="border-b border-success/30 bg-success/10 px-2.5 py-1.5 text-[11px] text-success">{notice}</div>
      )}

      {section === 'changes' ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {/* Commit box */}
          <div className="border-b border-border p-2.5">
            <textarea
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              rows={2}
              placeholder="输入提交信息…"
              className="w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-primary"
            />
            <div className="mt-1.5 flex items-center gap-1.5">
              <button
                type="button"
                disabled={!commitMessage.trim() || stagedFiles.length === 0 || Boolean(busy)}
                onClick={() => {
                  const msg = commitMessage.trim()
                  void runAction('提交', async () => {
                    const res = await api.gitCommit(root, msg)
                    setCommitMessage('')
                    setNotice(`已提交 ${res.hash}`)
                  })
                }}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
              >
                <GitCommitHorizontal className="size-3.5" />
                提交 ({stagedFiles.length})
              </button>
              <button
                type="button"
                title="推送到远端 (git push)"
                disabled={Boolean(busy)}
                onClick={() =>
                  void runAction('推送', async () => {
                    const res = await api.gitPush(root)
                    setNotice(res.output || '推送成功')
                  })
                }
                className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary px-2 py-1 text-[11px] font-medium text-foreground hover:bg-secondary/80 disabled:opacity-40"
              >
                <Upload className="size-3" />
                推送
              </button>
            </div>
            {commitMessage.trim() && stagedFiles.length === 0 && unstagedFiles.length > 0 && (
              <div className="mt-1 text-[10px] text-muted-foreground">请先点击文件右侧「+」暂存后再提交</div>
            )}
          </div>

          {/* View all diff shortcut */}
          {(status?.files.length ?? 0) > 0 && (
            <div className="border-b border-border px-2.5 py-1.5">
              <button
                type="button"
                onClick={() => onOpenDiff(status?.repoRoot || root, true)}
                className="w-full rounded border border-border bg-secondary/50 px-2 py-1 text-center text-[11px] font-medium text-foreground hover:bg-secondary"
              >
                查看全部工作区 Diff（含未跟踪文件）
              </button>
            </div>
          )}

          {/* Staged */}
          <div className="border-b border-border/60 py-1.5">
            <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
              <span>已暂存 ({stagedFiles.length})</span>
              {stagedFiles.length > 0 && (
                <button
                  type="button"
                  title="全部取消暂存"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    void runAction('取消暂存', () => api.gitUnstage(root, undefined, true).then(() => undefined))
                  }
                  className="rounded p-0.5 hover:bg-secondary hover:text-foreground"
                >
                  <Minus className="size-3.5" />
                </button>
              )}
            </div>
            {stagedFiles.map((file) => {
              const badge = statusBadge(file)
              const name = file.path.slice(file.path.lastIndexOf('/') + 1)
              return (
                <div
                  key={`s:${file.path}`}
                  className="group flex items-center gap-1.5 px-2.5 py-1 hover:bg-secondary/60"
                >
                  <span className={`w-3 shrink-0 font-mono text-[10px] font-semibold ${badge.color}`}>
                    {badge.label}
                  </span>
                  <button
                    type="button"
                    title={file.path}
                    onClick={() => onOpenDiff(file.fullPath, false)}
                    className="min-w-0 flex-1 truncate text-left text-foreground hover:underline"
                  >
                    {name}
                    {name !== file.path && <span className="ml-1 text-[10px] text-muted-foreground">{file.path}</span>}
                  </button>
                  <button
                    type="button"
                    title="取消暂存"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void runAction('取消暂存', () => api.gitUnstage(root, [file.path]).then(() => undefined))
                    }
                    className="rounded p-1 text-muted-foreground opacity-80 hover:bg-card hover:text-foreground md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                  >
                    <Minus className="size-3.5 md:size-3" />
                  </button>
                </div>
              )
            })}
          </div>

          {/* Unstaged + Untracked */}
          <div className="py-1.5">
            <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
              <span>未暂存 / 未跟踪 ({unstagedFiles.length})</span>
              {unstagedFiles.length > 0 && (
                <button
                  type="button"
                  title="全部暂存"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    void runAction('暂存', () => api.gitStage(root, undefined, true).then(() => undefined))
                  }
                  className="rounded p-0.5 hover:bg-secondary hover:text-foreground"
                >
                  <Plus className="size-3.5" />
                </button>
              )}
            </div>
            {unstagedFiles.length === 0 && stagedFiles.length === 0 && (
              <div className="px-2.5 py-4 text-center text-muted-foreground/70">工作区干净，没有未提交改动</div>
            )}
            {unstagedFiles.map((file) => {
              const badge = statusBadge(file)
              const name = file.path.slice(file.path.lastIndexOf('/') + 1)
              return (
                <div
                  key={`u:${file.path}`}
                  className="group flex items-center gap-1.5 px-2.5 py-1 hover:bg-secondary/60"
                >
                  <span className={`w-3 shrink-0 font-mono text-[10px] font-semibold ${badge.color}`}>
                    {badge.label}
                  </span>
                  <button
                    type="button"
                    title={file.path}
                    onClick={() =>
                      file.untracked && onOpenFile ? onOpenFile(file.fullPath, name) : onOpenDiff(file.fullPath, false)
                    }
                    className="min-w-0 flex-1 truncate text-left text-foreground hover:underline"
                  >
                    {name}
                    {name !== file.path && <span className="ml-1 text-[10px] text-muted-foreground">{file.path}</span>}
                  </button>
                  <button
                    type="button"
                    title={file.untracked ? '删除未跟踪文件' : '撤销改动'}
                    disabled={Boolean(busy)}
                    onClick={() => {
                      const prompt = file.untracked
                        ? `确定永久删除未跟踪文件 ${file.path}？`
                        : `确定撤销对 ${file.path} 的未暂存改动？`
                      if (!window.confirm(prompt)) return
                      void runAction('撤销改动', () => api.gitDiscard(root, [file.path]).then(() => undefined))
                    }}
                    className="rounded p-1 text-muted-foreground opacity-80 hover:bg-card hover:text-destructive md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                  >
                    <Undo2 className="size-3.5 md:size-3" />
                  </button>
                  <button
                    type="button"
                    title="暂存"
                    disabled={Boolean(busy)}
                    onClick={() => void runAction('暂存', () => api.gitStage(root, [file.path]).then(() => undefined))}
                    className="rounded p-1 text-muted-foreground opacity-80 hover:bg-card hover:text-foreground md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                  >
                    <Plus className="size-3.5 md:size-3" />
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        /* Worktrees tab */
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2.5">
          <p className="mb-2 text-[11px] text-muted-foreground">
            用 Git Worktree 为不同 Agent 会话创建独立工作目录，并行修改同一仓库不互相干扰。
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!wtBranch.trim()) return
              const branch = wtBranch.trim()
              const customPath = wtPath.trim() || undefined
              void runAction('创建 Worktree', async () => {
                await api.gitCreateWorktree(root, { branch, path: customPath })
                setWtBranch('')
                setWtPath('')
                setNotice(`已创建 Worktree (${branch})`)
              })
            }}
            className="mb-3 space-y-1.5 rounded-md border border-border bg-secondary/30 p-2"
          >
            <input
              value={wtBranch}
              onChange={(e) => setWtBranch(e.target.value)}
              placeholder="分支名（如 feat/auth，不存在将自动新建）"
              className="w-full rounded border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary"
            />
            <input
              value={wtPath}
              onChange={(e) => setWtPath(e.target.value)}
              placeholder="目录路径（留空自动在同级目录生成）"
              className="w-full rounded border border-border bg-background px-2 py-1 text-xs outline-none focus:border-primary"
            />
            <button
              type="submit"
              disabled={!wtBranch.trim() || Boolean(busy)}
              className="inline-flex w-full items-center justify-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
            >
              <FolderGit2 className="size-3.5" />
              新建 Worktree
            </button>
          </form>

          <div className="space-y-1.5">
            {worktrees.map((wt) => (
              <div key={wt.path} className="rounded-md border border-border bg-card p-2">
                <div className="flex items-center gap-1.5">
                  <GitBranch className="size-3.5 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {wt.branch ?? (wt.detached ? `detached @ ${wt.head.slice(0, 7)}` : 'bare')}
                  </span>
                  {wt.main && (
                    <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      主工作树
                    </span>
                  )}
                </div>
                <div className="mt-1 truncate font-mono text-[10px] text-muted-foreground" title={wt.path}>
                  {wt.path}
                </div>
                <div className="mt-2 flex items-center gap-1.5">
                  {onCreateSessionInDir && (
                    <button
                      type="button"
                      onClick={() => onCreateSessionInDir(wt.path)}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-border bg-secondary px-2 py-1 text-[11px] font-medium text-foreground hover:bg-secondary/80"
                    >
                      <MessageSquarePlus className="size-3" />
                      在此新建会话
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenDiff(wt.path, true)}
                    className="rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    Diff
                  </button>
                  {!wt.main && (
                    <button
                      type="button"
                      title="删除 Worktree"
                      disabled={Boolean(busy)}
                      onClick={() => {
                        if (!window.confirm(`确定删除 Worktree 目录 ${wt.path}？`)) return
                        void runAction('删除 Worktree', () =>
                          api.gitRemoveWorktree(root, wt.path).then(() => undefined),
                        )
                      }}
                      className="rounded p-1 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
