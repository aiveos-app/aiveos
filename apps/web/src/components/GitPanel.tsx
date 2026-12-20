import { useEffect, useState, useRef, useCallback, useLayoutEffect } from 'react'
import {
  Check,
  ChevronLeft,
  Ellipsis,
  GitBranch,
  GitCommitHorizontal,
  FolderGit2,
  RefreshCw,
  LoaderCircle,
  ArrowUp,
  MessageSquarePlus,
  Sparkles,
  Minus,
  Plus,
} from 'lucide-react'
import type { GitFileStatus, GitStatusResponse, GitBranchesResponse, GitWorktree } from '@aiveos/protocol'
import { useRunnerApi } from '../lib/api'
import { useRunnerId } from '../lib/runnerScope'
import {
  gitDrafts,
  gitChanged,
  gitSelected,
  gitScroll,
  useGitRefresh,
  type GitRange,
  type GitSelection,
} from '../lib/gitReview'
import { requestCommitTitle, commitTitleFor, dismissCommitTitle } from '../lib/commitSuggestion'
import { requestComposerInsert } from '../lib/composerBridge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog'
import { DesktopSessionCreation } from './desktop/DesktopAgentSidebar'
import { getRunnerSnapshot } from '../lib/runnerSnapshot'
import { useNavigate } from 'react-router-dom'
import { runnerPath } from '../lib/runner'
import { notifySessionCreated } from '../lib/sessionLists'

interface Props {
  root: string
  onOpenDiff: (path: string, directory: boolean, git: GitSelection) => void
  onCreateSessionInDir?: (cwd: string) => void
  onCount?: (n: number) => void
  onDraftReady?: () => void
  runnerName?: string
  threadId?: string
}
const baseButton =
  'inline-flex min-h-11 md:min-h-8 items-center justify-center rounded-lg px-2 gap-1.5 text-sm md:text-xs disabled:opacity-45'
const btn = baseButton + ' hover:bg-secondary'
const primary = baseButton + ' bg-primary text-primary-foreground hover:bg-primary/90 font-medium'
const field =
  'w-full min-w-0 rounded-lg border border-border bg-background px-2 py-2 text-base md:text-xs focus:border-primary'
const icon = 'grid size-11 md:size-8 shrink-0 place-items-center rounded-lg hover:bg-secondary disabled:opacity-40'
const label = 'text-xs font-medium text-muted-foreground'
function friendly(err: unknown) {
  const msg = err instanceof Error ? err.message : 'Git 操作失败'
  if (msg === 'path_not_allowed' || msg === 'not_found') return '请在「设置 → 更新」升级当前执行机。'
  if (msg.includes('outside the allowed workspace')) return '目录超出当前工作区权限，请选择已授权的目录。'
  return msg
}
export default function GitPanel({
  root,
  onOpenDiff,
  onCreateSessionInDir,
  onCount,
  runnerName,
  threadId,
  onDraftReady,
}: Props) {
  const runner = useRunnerId(),
    api = useRunnerApi(),
    navigate = useNavigate()
  const [status, setStatus] = useState<GitStatusResponse>()
  const [branches, setBranches] = useState<GitBranchesResponse>()
  const [trees, setTrees] = useState<GitWorktree[]>([])
  const [mode, setMode] = useState<'changes' | 'branch' | 'tree'>('changes')
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(false)
  const [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const [branch, setBranch] = useState(''),
    [base, setBase] = useState(''),
    [path, setPath] = useState('')
  const [target, setTarget] = useState<{ key: string; path?: string; error?: string }>()
  const [session, setSession] = useState('')
  const [confirmState, setConfirmState] = useState<{
    title: string
    description: string
    confirmLabel: string
    destructive?: boolean
    onConfirm: () => void
  } | null>(null)
  const [, redraw] = useState(0)
  const serial = useRef(0)
  const repo = status?.repoRoot || root
  const draftKey = JSON.stringify([runner, repo, status?.branch])
  const message = gitDrafts.get(draftKey) ?? ''
  const selecting = gitSelected.has(draftKey)
  const selected = gitSelected.get(draftKey) ?? []
  const setSelected = (paths?: string[]) => {
    if (paths) gitSelected.set(draftKey, paths)
    else gitSelected.delete(draftKey)
    redraw((n) => n + 1)
  }
  const list = useRef<HTMLDivElement>(null)
  const refresh = useCallback(async () => {
    if (!root) return
    const id = ++serial.current
    setLoading(true)
    try {
      const result = await api.gitStatus(root)
      if (id !== serial.current) return
      setStatus(result)
      onCount?.(result.files.length)
      setError('')
      const key = JSON.stringify([runner, result.repoRoot || root, result.branch])
      const saved = gitSelected.get(key)
      if (saved) {
        const active = new Set(result.files.filter((f) => f.unstaged || f.untracked).map((f) => f.path))
        const valid = saved.filter((p) => active.has(p))
        if (active.size && (!saved.length || valid.length)) gitSelected.set(key, valid)
        else gitSelected.delete(key)
      }
      if (result.isRepo && mode !== 'changes') {
        const br = await api.gitBranches(root)
        if (id === serial.current) setBranches(br)
        if (mode === 'tree') {
          const wt = await api.gitWorktrees(root)
          if (id === serial.current) setTrees(wt.worktrees)
        }
      }
    } catch (e) {
      if (id === serial.current) setError(friendly(e))
    } finally {
      if (id === serial.current) setLoading(false)
    }
  }, [root, api, onCount, mode, runner])
  useEffect(() => {
    void refresh()
    return () => {
      serial.current++
    }
  }, [refresh])
  useGitRefresh(repo, refresh)
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = gitScroll.get(draftKey) ?? 0
  }, [draftKey, mode, Boolean(status)])
  const targetKey = JSON.stringify([repo, branch, path])
  useEffect(() => {
    if (mode !== 'tree' || !branch.trim()) return
    let active = true
    const timer = setTimeout(
      () =>
        void api.gitWorktreeTarget(repo, branch.trim(), path.trim() || undefined).then(
          (r) => {
            if (active) setTarget({ key: targetKey, path: r.targetPath })
          },
          (err) => {
            if (active) setTarget({ key: targetKey, error: friendly(err) })
          },
        ),
      300,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [api, repo, branch, path, mode, targetKey])
  const action = async (fn: () => Promise<unknown>, success = '') => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await fn()
      if (success) setNotice(success)
      gitChanged(runner, repo)
    } catch (e) {
      setError(friendly(e))
    } finally {
      setBusy(false)
    }
  }
  if (!root) return <p className="p-4 text-sm">请先选择工作目录</p>
  if (!status && loading)
    return (
      <div role="status" className="flex items-center gap-2 p-4 text-xs">
        <LoaderCircle className="size-4 animate-spin" />
        正在读取改动…
      </div>
    )
  const files = status?.files ?? [],
    staged = files.filter((f) => f.staged),
    working = files.filter((f) => f.unstaged || f.untracked)
  const stagedPaths = staged.map((f) => f.path + (f.unstaged ? '（部分）' : '')).join('、')
  const edit = (value: string) => {
    if (value) gitDrafts.set(draftKey, value)
    else gitDrafts.delete(draftKey)
    redraw((rev) => rev + 1)
  }
  const start = (cwd: string) => (onCreateSessionInDir ? onCreateSessionInDir(cwd) : setSession(cwd))
  const suggestion = status && commitTitleFor(runner, status, threadId)
  const ask = async () => {
    if (!status || busy) return
    setBusy(true)
    setError('')
    try {
      const { diff } = await api.gitDiff(repo, undefined, true)
      if (!diff.trim()) return setNotice('请先暂存需要提交的改动。')
      const current = await api.gitStatus(repo)
      if (current.branch !== status.branch || current.stagedRevision !== status.stagedRevision) {
        gitChanged(runner, repo)
        throw new Error('暂存区已变化，请再次核对。')
      }
      const inserted = requestComposerInsert({
        runnerId: runner,
        threadId,
        cwd: threadId ? undefined : root,
        ...requestCommitTitle(runner, current, diff),
      })
      if (inserted) onDraftReady?.()
      setNotice(inserted ? '已插入会话，请核对后发送。' : '已保存请求，打开该目录的会话后可核对发送。')
    } catch (e) {
      setError(friendly(e))
    } finally {
      setBusy(false)
    }
  }
  const unstagePaths = (f: GitFileStatus) => (f.index === 'R' && f.origPath ? [f.path, f.origPath] : [f.path])
  function group(items: GitFileStatus[], range: GitRange) {
    const ready = range === 'staged'
    if (!items.length) return null
    return (
      <section key={range} className="pb-2">
        <div className="flex items-center gap-1 px-3 py-1">
          <span className={label}>
            {ready ? '已暂存' : '待处理'} · {items.length}
          </span>
          {!ready && !selecting && (
            <button type="button" className={btn + ' ml-auto'} disabled={busy} onClick={() => setSelected([])}>
              多选
            </button>
          )}
          {(!selecting || !ready) && (
            <button
              type="button"
              className={btn + (ready || selecting ? ' ml-auto' : '')}
              disabled={busy}
              onClick={() =>
                selecting
                  ? setSelected(selected.length === items.length ? [] : items.map((f) => f.path))
                  : void action(() =>
                      ready
                        ? api.gitUnstage(repo, items.flatMap(unstagePaths))
                        : api.gitStage(
                            repo,
                            items.map((f) => f.path),
                          ),
                    )
              }
            >
              {selecting
                ? selected.length === items.length
                  ? '清空选择'
                  : '全选'
                : ready
                  ? '全部取消暂存'
                  : '全部暂存'}
            </button>
          )}
        </div>
        {items.map((file) => {
          const i = file.path.lastIndexOf('/'),
            code = file.untracked ? 'U' : ready ? file.index : file.working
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
                      setSelected(e.target.checked ? [...selected, file.path] : selected.filter((p) => p !== file.path))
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
                  {file.untracked
                    ? '未跟踪'
                    : ((
                        { M: '修改', A: '新增', D: '删除', R: '重命名', C: '复制', U: '冲突', T: '类型变化' } as Record<
                          string,
                          string
                        >
                      )[code] ?? code)}
                </span>
              </button>
              {!selecting && (
                <button
                  type="button"
                  className={icon}
                  disabled={busy}
                  aria-label={(ready ? '取消暂存 ' : '暂存 ') + file.path}
                  title={ready ? '取消暂存' : '暂存'}
                  onClick={() =>
                    void action(() =>
                      ready ? api.gitUnstage(repo, unstagePaths(file)) : api.gitStage(repo, [file.path]),
                    )
                  }
                >
                  {ready ? <Minus className="size-4" /> : <Plus className="size-4" />}
                </button>
              )}
              {!ready && !selecting && (
                <DropdownMenu>
                  <DropdownMenuTrigger aria-label={file.path + ' 更多操作'} className={icon} disabled={busy}>
                    <Ellipsis className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      className="min-h-11 text-destructive"
                      onSelect={() => {
                        setConfirmState({
                          title: file.untracked ? '永久删除未跟踪文件？' : '放弃未暂存的修改？',
                          description: `${file.untracked ? '此操作无法撤销。' : '已暂存内容会保留。'}\n${file.path}`,
                          confirmLabel: file.untracked ? '永久删除' : '放弃修改',
                          destructive: true,
                          onConfirm: () => {
                            void action(() => api.gitDiscard(repo, [file.path]))
                          },
                        })
                      }}
                    >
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
  return (
    <div className="flex h-full min-h-0 flex-col text-sm md:text-xs">
      <div className="shrink-0 border-b border-border px-2 py-1.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="分支管理"
            onClick={() => {
              setMode(mode === 'changes' ? 'branch' : 'changes')
              setBranch('')
              setError('')
            }}
            className={btn + ' min-w-0 flex-1 justify-start'}
          >
            {mode === 'changes' ? <GitBranch className="size-4 shrink-0" /> : <ChevronLeft className="size-4" />}
            <span className="truncate">{mode === 'changes' ? status?.branch || 'HEAD' : '返回改动'}</span>
          </button>
          <button
            type="button"
            className={icon}
            title="工作树"
            aria-label="工作树"
            aria-pressed={mode === 'tree'}
            onClick={() => {
              setMode(mode === 'tree' ? 'changes' : 'tree')
              setBranch('')
              setError('')
            }}
          >
            <FolderGit2 className="size-4" />
          </button>
          <button
            type="button"
            title="刷新 Git 状态"
            disabled={busy || loading}
            className={icon}
            onClick={() => gitChanged(runner, repo)}
          >
            <RefreshCw className={'size-4 ' + (loading ? 'animate-spin' : '')} />
          </button>
        </div>
        <p className="truncate px-2 pb-1 text-xs text-muted-foreground" title={repo}>
          {runnerName && runnerName + ' / '}
          {repo.split(/[\\/]/).filter(Boolean).at(-1)}{' '}
          {status?.upstream ? ' · ↑' + status.ahead + ' ↓' + status.behind : ' · 未关联上游'}
        </p>
      </div>
      {(error || notice) && (
        <button
          type="button"
          className={
            'max-h-28 shrink-0 overflow-auto break-words border-b border-border p-3 text-left text-xs ' +
            (error ? 'text-destructive' : 'text-muted-foreground')
          }
          onClick={() => {
            setError('')
            setNotice('')
          }}
        >
          <span role={error ? 'alert' : 'status'}>{error || notice}</span> ×
        </button>
      )}
      {status && !status.isRepo ? (
        <p className="p-4 text-muted-foreground">当前目录不是 Git 仓库，请在文件页选择项目。</p>
      ) : mode === 'changes' ? (
        <>
          <div
            ref={list}
            onScroll={(e) => gitScroll.set(draftKey, e.currentTarget.scrollTop)}
            className="min-h-0 flex-1 overflow-y-auto"
          >
            {files.length ? (
              <div className="flex flex-wrap items-center justify-between gap-1 border-b border-border px-2 py-1.5">
                <button
                  type="button"
                  className={btn}
                  onClick={() => onOpenDiff(repo, true, { repo, cwd: root, threadId })}
                >
                  全部改动 · {files.length}
                </button>
                {!selecting && staged.length > 0 && (
                  <button
                    type="button"
                    className={btn + ' text-primary'}
                    onClick={() => onOpenDiff(repo, true, { repo, cwd: root, threadId, range: 'staged' })}
                  >
                    核对提交
                  </button>
                )}
              </div>
            ) : (
              status && (
                <div className="flex flex-col items-center gap-2 px-3 py-10 text-muted-foreground">
                  <Check className="size-6 text-success" />
                  工作区干净
                </div>
              )
            )}
            {group(working, 'working')}
            {group(staged, 'staged')}
          </div>
          {status?.isRepo &&
            (selecting ? (
              <div className="shrink-0 space-y-2 border-t border-border bg-card p-3">
                <p className={label} role="status">
                  已选 {selected.length} 个文件，所选改动尚未暂存
                </p>
                <div className="flex items-center gap-2">
                  <button type="button" className={btn} disabled={busy} onClick={() => setSelected()}>
                    取消
                  </button>
                  <button
                    type="button"
                    className={primary + ' flex-1'}
                    disabled={busy || loading || !selected.length}
                    onClick={() =>
                      void action(async () => {
                        await api.gitStage(repo, selected)
                        setSelected()
                      }, '已暂存所选改动，请核对提交范围。')
                    }
                  >
                    暂存选中 ({selected.length})
                  </button>
                </div>
              </div>
            ) : (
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
                      className={btn + ' min-w-0 flex-1 text-primary'}
                      disabled={busy || loading}
                      title={suggestion}
                      onClick={() =>
                        void action(async () => {
                          const current = await api.gitStatus(repo)
                          if (
                            current.branch !== status.branch ||
                            current.stagedRevision !== status.stagedRevision ||
                            commitTitleFor(runner, current, threadId) !== suggestion
                          ) {
                            gitChanged(runner, repo)
                            throw new Error('暂存区或建议已变化，请重新生成。')
                          }
                          if (gitDrafts.get(draftKey)?.trim()) {
                            setConfirmState({
                              title: '替换当前提交草稿？',
                              description: suggestion,
                              confirmLabel: '替换草稿',
                              onConfirm: () => {
                                edit(suggestion)
                                dismissCommitTitle(runner, status)
                              },
                            })
                            return
                          }
                          edit(suggestion)
                          dismissCommitTitle(runner, status)
                        })
                      }
                    >
                      <span className="truncate">采用建议 · {suggestion}</span>
                    </button>
                    <button
                      type="button"
                      className={btn}
                      onClick={() => {
                        dismissCommitTitle(runner, status)
                        redraw((n) => n + 1)
                      }}
                    >
                      忽略
                    </button>
                  </div>
                )}
                <textarea
                  className={field + ' block resize-none'}
                  disabled={busy}
                  rows={2}
                  placeholder="提交信息"
                  value={message}
                  onChange={(e) => edit(e.target.value)}
                />
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className={primary + ' flex-1'}
                    disabled={busy || loading || !message.trim() || !staged.length}
                    onClick={() =>
                      void action(async () => {
                        const current = await api.gitStatus(repo)
                        if (
                          current.branch !== status.branch ||
                          current.stagedRevision !== status.stagedRevision ||
                          JSON.stringify(current.files.filter((f) => f.staged)) !== JSON.stringify(staged)
                        ) {
                          gitChanged(runner, repo)
                          throw new Error('暂存区已变化，请再次核对。')
                        }
                        const res = await api.gitCommit(repo, message.trim(), status.stagedRevision)
                        dismissCommitTitle(runner, status)
                        edit('')
                        setNotice('已提交 ' + res.hash)
                      })
                    }
                  >
                    <GitCommitHorizontal className="size-4" />
                    提交已暂存 ({staged.length})
                  </button>
                  <button
                    type="button"
                    className={icon}
                    disabled={busy || !staged.length}
                    aria-label="请 Agent 拟提交信息"
                    title="请 Agent 拟提交信息"
                    onClick={() => void ask()}
                  >
                    <Sparkles className="size-4" />
                  </button>
                </div>
                {!staged.length && working.length > 0 && (
                  <p className={label}>点击文件旁的 ＋ 暂存，或选择多个文件。</p>
                )}
                {status.upstream && (
                  <button
                    type="button"
                    className={btn + ' w-full border border-border'}
                    disabled={busy || !status.ahead}
                    onClick={() => {
                      const upstream = status.upstream
                      if (!upstream) return
                      const ahead = status.ahead
                      setConfirmState({
                        title: '确认推送提交？',
                        description: `将本地 ${ahead} 条提交推送到 ${upstream}。`,
                        confirmLabel: '确认推送',
                        onConfirm: () => {
                          void action(async () => {
                            const r = await api.gitPush(repo)
                            setNotice(r.output)
                          })
                        },
                      })
                    }}
                  >
                    <ArrowUp className="size-4" />
                    推送 {status.ahead} 到 <span className="truncate">{status.upstream}</span>
                  </button>
                )}
              </div>
            ))}
        </>
      ) : (
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
          <h3 className="text-sm font-semibold">{mode === 'tree' ? '工作树' : '管理分支'}</h3>
          {mode === 'branch' && !status?.upstream && (
            <p className="text-xs leading-5 text-muted-foreground">
              尚未关联上游。在终端确认远端后运行 <code>git push -u &lt;远端名&gt; HEAD</code> 即可关联。
            </p>
          )}
          {mode === 'branch' &&
            branches?.branches.map((b) => (
              <button
                key={b}
                type="button"
                disabled={busy || b === status?.branch}
                className={btn + ' w-full justify-start truncate'}
                onClick={() =>
                  void action(async () => {
                    await api.gitCheckout(repo, b)
                    setMode('changes')
                  }, '已切换到 ' + b)
                }
              >
                {b === status?.branch && <Check className="size-4" />}
                {b}
              </button>
            ))}
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (!branch.trim() || busy) return
              if (mode === 'tree' && (target?.key !== targetKey || !target.path)) return
              void action(
                async () => {
                  if (mode === 'branch') {
                    await api.gitCheckout(repo, branch.trim(), true)
                    setMode('changes')
                  } else {
                    await api.gitCreateWorktree(repo, {
                      branch: branch.trim(),
                      path: target?.path,
                      baseBranch: base || undefined,
                    })
                    setPath('')
                  }
                  setBranch('')
                },
                mode === 'tree' ? '已创建工作树，可在下方新建会话。' : '已创建并切换分支',
              )
            }}
          >
            <input
              className={field}
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              placeholder={mode === 'tree' ? '新分支或现有分支' : '新分支名称'}
            />
            {mode === 'tree' && (
              <>
                {!branches?.branches.includes(branch.trim()) && (
                  <select
                    aria-label="基准分支"
                    value={base}
                    onChange={(e) => setBase(e.target.value)}
                    className={field}
                  >
                    <option value="">基于当前 HEAD</option>
                    {branches?.branches.map((b) => (
                      <option key={b} value={b}>
                        基于 {b}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  className={field}
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  placeholder="新目录（默认同级）"
                />
                {branch.trim() && (
                  <p className={'break-all text-xs ' + (target?.error ? 'text-destructive' : 'text-muted-foreground')}>
                    {target?.key === targetKey ? target.path || target.error : '正在检查目录…'}
                  </p>
                )}
              </>
            )}
            <button
              type="submit"
              className={primary + ' w-full'}
              disabled={busy || !branch.trim() || (mode === 'tree' && (target?.key !== targetKey || !target.path))}
            >
              {mode === 'tree' ? '创建工作树' : '创建并切换分支'}
            </button>
          </form>
          {mode === 'tree' &&
            trees.map((t) => (
              <section key={t.path} className="space-y-2 border-t border-border pt-3">
                <strong className="break-all">
                  {t.branch || t.head.slice(0, 7)}
                  {t.main ? ' · 主工作树' : ''}
                </strong>
                <p className="break-all text-xs text-muted-foreground">{t.path}</p>
                <div className="flex flex-wrap gap-1">
                  <button type="button" className={btn + ' border border-border'} onClick={() => start(t.path)}>
                    <MessageSquarePlus className="size-4" />
                    在此新建会话
                  </button>
                  <button type="button" className={btn} onClick={() => onOpenDiff(t.path, true, { repo: t.path })}>
                    改动
                  </button>
                  {!t.main && (
                    <button
                      type="button"
                      disabled={busy}
                      className={btn + ' text-destructive'}
                      onClick={() => {
                        setConfirmState({
                          title: '移除工作树？',
                          description: t.path,
                          confirmLabel: '确认移除',
                          destructive: true,
                          onConfirm: () => {
                            void action(() => api.gitRemoveWorktree(repo, t.path))
                          },
                        })
                      }}
                    >
                      移除
                    </button>
                  )}
                </div>
              </section>
            ))}
        </div>
      )}
      {session && (
        <DesktopSessionCreation
          mobile
          filter="all"
          cwd={session}
          runner={getRunnerSnapshot()?.data.find((r) => r.id === runner)}
          onClose={() => setSession('')}
          onCreated={(s) => {
            notifySessionCreated(runner, s)
            navigate(runnerPath('/chat/' + encodeURIComponent(s.id), runner))
          }}
        />
      )}
      <AlertDialog open={Boolean(confirmState)} onOpenChange={(open) => !open && setConfirmState(null)}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmState?.title}</AlertDialogTitle>
            <AlertDialogDescription className="break-all whitespace-pre-wrap">
              {confirmState?.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant={confirmState?.destructive ? 'destructive' : 'default'}
              onClick={() => {
                const run = confirmState?.onConfirm
                setConfirmState(null)
                run?.()
              }}
            >
              {confirmState?.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
