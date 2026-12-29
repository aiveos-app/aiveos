import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, GitCompare, LoaderCircle } from 'lucide-react'
import type { GitFileStatus } from '@aiveos/protocol'
import { useRunnerId } from '../lib/runnerScope'
import { gitChanged, gitDrafts, gitScroll, gitSelected, type GitSelection } from '../lib/gitReview'
import { commitTitleFor, dismissCommitTitle, requestCommitTitle } from '../lib/commitSuggestion'
import { requestComposerInsert } from '../lib/composerBridge'
import { type GitConfirmState, friendlyGitError, gitBtn } from './git/gitStyles'
import { GitChangesGroup, GitCommitBox } from './git/GitChangesGroup'
import { GitBranchTreeView } from './git/GitBranchTreeView'
import { GitHistoryGraph } from './git/GitHistoryGraph'
import { GitPanelHeader, GitPanelModals } from './git/GitPanelChrome'
import { useGitGraphResize } from './git/useGitGraphResize'
import { useGitPanelData } from './git/useGitPanelData'

interface Props {
  root: string
  onOpenDiff: (path: string, directory: boolean, git: GitSelection) => void
  onCreateSessionInDir?: (cwd: string) => void
  onCount?: (n: number) => void
  onDraftReady?: () => void
  runnerName?: string
  threadId?: string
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
  const runner = useRunnerId()
  const [mode, setMode] = useState<'changes' | 'branch' | 'tree'>('changes')
  const [changesOpen, setChangesOpen] = useState(true)
  const [graphOpen, setGraphOpen] = useState(true)
  const [branch, setBranch] = useState('')
  const [base, setBase] = useState('')
  const [path, setPath] = useState('')
  const [session, setSession] = useState('')
  const [confirmState, setConfirmState] = useState<GitConfirmState | null>(null)
  const [, redraw] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const graphResize = useGitGraphResize()

  const {
    api,
    repo,
    status,
    branches,
    trees,
    busy,
    setBusy,
    loading,
    error,
    setError,
    notice,
    setNotice,
    target,
    targetKey,
    action,
  } = useGitPanelData({ root, runner, mode, branch, path, onCount })

  const draftKey = JSON.stringify([runner, repo, status?.branch])
  const message = gitDrafts.get(draftKey) ?? ''
  const selecting = gitSelected.has(draftKey)
  const selected = gitSelected.get(draftKey) ?? []
  const setSelected = (paths?: string[]) => {
    if (paths) gitSelected.set(draftKey, paths)
    else gitSelected.delete(draftKey)
    redraw((n) => n + 1)
  }

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = gitScroll.get(draftKey) ?? 0
  }, [draftKey, mode, Boolean(status)])

  if (!root) return <p className="p-4 text-sm">请先选择工作目录</p>
  if (!status && loading)
    return (
      <div role="status" className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
        <LoaderCircle className="size-3.5 animate-spin" />
        正在读取改动…
      </div>
    )

  const files = status?.files ?? []
  const staged = files.filter((f) => f.staged)
  const working = files.filter((f) => f.unstaged || f.untracked)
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
      setError(friendlyGitError(e))
    } finally {
      setBusy(false)
    }
  }

  const handleFetch = () => {
    void action(async () => {
      const r = await api.gitFetch(repo)
      setNotice(r.output)
    })
  }

  const handlePull = () => {
    if (!status?.upstream) return
    void action(async () => {
      const r = await api.gitPull(repo)
      setNotice(r.output)
    })
  }

  const handlePush = () => {
    if (!status?.upstream) return
    const upstream = status.upstream
    const ahead = status.ahead
    setConfirmState({
      title: '确认推送提交？',
      description: ahead > 0 ? `将本地 ${ahead} 条提交推送到 ${upstream}。` : `将当前分支推送到 ${upstream}。`,
      confirmLabel: '确认推送',
      onConfirm: () => {
        void action(async () => {
          const r = await api.gitPush(repo)
          setNotice(r.output)
        })
      },
    })
  }

  const handleDiscard = (file: GitFileStatus) => {
    setConfirmState({
      title: file.untracked ? '永久删除未跟踪文件？' : '放弃未暂存的修改？',
      description: `${file.untracked ? '此操作无法撤销。' : '已暂存内容会保留。'}\n${file.path}`,
      confirmLabel: file.untracked ? '永久删除' : '放弃修改',
      destructive: true,
      onConfirm: () => {
        void action(() => api.gitDiscard(repo, [file.path]))
      },
    })
  }

  const changesSectionClass = !changesOpen ? 'shrink-0' : 'flex min-h-0 flex-1 flex-col'

  return (
    <div className="flex h-full min-h-0 flex-col text-sm md:text-xs">
      <GitPanelHeader
        mode={mode}
        status={status}
        repo={repo}
        runnerName={runnerName}
        busy={busy}
        loading={loading}
        onToggleBranch={() => {
          setMode(mode === 'changes' ? 'branch' : 'changes')
          setBranch('')
          setError('')
        }}
        onToggleTree={() => {
          setMode(mode === 'tree' ? 'changes' : 'tree')
          setBranch('')
          setError('')
        }}
        onPush={handlePush}
        onRefresh={() => gitChanged(runner, repo)}
      />
      {(error || notice) && (
        <button
          type="button"
          className={`max-h-24 shrink-0 overflow-auto break-words border-b border-border px-2.5 py-1.5 text-left text-xs ${
            error ? 'text-destructive' : 'text-muted-foreground'
          }`}
          onClick={() => {
            setError('')
            setNotice('')
          }}
        >
          <span role={error ? 'alert' : 'status'}>{error || notice}</span> ×
        </button>
      )}
      {status && !status.isRepo ? (
        <p className="p-4 text-xs text-muted-foreground">当前目录不是 Git 仓库，请在文件页选择项目。</p>
      ) : mode === 'changes' ? (
        <div ref={graphResize.splitRef} className="flex min-h-0 flex-1 flex-col">
          {/* VS Code-style collapsible Changes section with compact Commit Box on top */}
          <section aria-label="更改" className={changesSectionClass}>
            <div className="flex h-7 shrink-0 items-center gap-1 px-1.5 select-none">
              <button
                type="button"
                onClick={() => setChangesOpen((v) => !v)}
                className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11px] font-semibold tracking-wide text-muted-foreground hover:text-foreground"
              >
                {changesOpen ? (
                  <ChevronDown className="size-3.5 shrink-0" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0" />
                )}
                <span>更改</span>
                {files.length > 0 && <span className="font-normal opacity-75">({files.length})</span>}
              </button>
              {changesOpen && files.length > 0 && (
                <button
                  type="button"
                  title="查看全部改动"
                  className={gitBtn}
                  onClick={() => onOpenDiff(repo, true, { repo, cwd: root, threadId })}
                >
                  <GitCompare className="size-3" />
                  <span>全部</span>
                </button>
              )}
              {changesOpen && !selecting && staged.length > 0 && (
                <button
                  type="button"
                  className={`${gitBtn} text-primary`}
                  onClick={() => onOpenDiff(repo, true, { repo, cwd: root, threadId, range: 'staged' })}
                >
                  核对提交
                </button>
              )}
            </div>

            {changesOpen && status?.isRepo && (
              <GitCommitBox
                status={status}
                staged={staged}
                selecting={selecting}
                selected={selected}
                busy={busy}
                loading={loading}
                message={message}
                suggestion={suggestion}
                onSetSelected={setSelected}
                onStageSelected={() =>
                  void action(async () => {
                    await api.gitStage(repo, selected)
                    setSelected()
                  }, '已暂存所选改动，请核对提交范围。')
                }
                onEditMessage={edit}
                onApplySuggestion={() =>
                  void action(async () => {
                    if (!suggestion) return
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
                onDismissSuggestion={() => {
                  dismissCommitTitle(runner, status)
                  redraw((n) => n + 1)
                }}
                onCommit={() =>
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
                    setNotice(`已提交 ${res.hash}`)
                  })
                }
                onAskAgent={() => void ask()}
              />
            )}

            {changesOpen && (
              <div
                ref={list}
                onScroll={(e) => gitScroll.set(draftKey, e.currentTarget.scrollTop)}
                className="min-h-0 flex-1 overflow-y-auto"
              >
                {files.length === 0 && status && (
                  <p className="px-3 py-2 text-[11px] text-muted-foreground">工作区干净，无待提交更改</p>
                )}
                <GitChangesGroup
                  items={working}
                  range="working"
                  repo={repo}
                  root={root}
                  threadId={threadId}
                  busy={busy}
                  selecting={selecting}
                  selected={selected}
                  onSetSelected={setSelected}
                  onOpenDiff={onOpenDiff}
                  onStage={(paths) => void action(() => api.gitStage(repo, paths))}
                  onUnstage={(paths) => void action(() => api.gitUnstage(repo, paths))}
                  onDiscard={handleDiscard}
                />
                <GitChangesGroup
                  items={staged}
                  range="staged"
                  repo={repo}
                  root={root}
                  threadId={threadId}
                  busy={busy}
                  selecting={selecting}
                  selected={selected}
                  onSetSelected={setSelected}
                  onOpenDiff={onOpenDiff}
                  onStage={(paths) => void action(() => api.gitStage(repo, paths))}
                  onUnstage={(paths) => void action(() => api.gitUnstage(repo, paths))}
                  onDiscard={handleDiscard}
                />
              </div>
            )}
          </section>

          {/* VS Code-style draggable divider between Changes and Commit Graph */}
          {status?.isRepo && changesOpen && graphOpen && (
            <hr
              aria-orientation="horizontal"
              aria-label="调整提交图表高度"
              aria-valuemin={15}
              aria-valuemax={80}
              aria-valuenow={Math.round(graphResize.ratio * 100)}
              title="拖拽调整图表高度，双击恢复默认 1/3"
              tabIndex={0}
              {...graphResize.handleProps}
              className={`relative z-10 -my-1 mx-0 h-2 w-full shrink-0 cursor-row-resize touch-none border-0 bg-transparent select-none focus-visible:outline-none before:pointer-events-none before:absolute before:inset-x-0 before:top-1/2 before:-translate-y-1/2 before:transition-colors before:content-[''] ${
                graphResize.dragging
                  ? 'before:h-[3px] before:bg-primary'
                  : 'before:h-[2px] before:bg-transparent hover:before:bg-primary focus-visible:before:bg-primary'
              }`}
            />
          )}

          {/* VS Code-style collapsible Commit History Graph */}
          {status?.isRepo && (
            <GitHistoryGraph
              repo={repo}
              root={root}
              threadId={threadId}
              status={status}
              busy={busy}
              open={graphOpen}
              fillHeight={!changesOpen}
              sectionRef={graphResize.graphRef}
              sectionStyle={{ height: `var(--git-graph-live-height, ${(graphResize.ratio * 100).toFixed(2)}%)` }}
              onToggleOpen={() => setGraphOpen((v) => !v)}
              onFetch={handleFetch}
              onPull={handlePull}
              onPush={handlePush}
              onRefreshAll={() => gitChanged(runner, repo)}
              onOpenDiff={onOpenDiff}
            />
          )}
        </div>
      ) : (
        <GitBranchTreeView
          mode={mode}
          status={status}
          branches={branches}
          trees={trees}
          busy={busy}
          branch={branch}
          base={base}
          path={path}
          target={target}
          targetKey={targetKey}
          onBranchChange={setBranch}
          onBaseChange={setBase}
          onPathChange={setPath}
          onCheckout={(b) =>
            void action(async () => {
              await api.gitCheckout(repo, b)
              setMode('changes')
            }, `已切换到 ${b}`)
          }
          onSubmitForm={() => {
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
          onStartSession={start}
          onOpenDiff={onOpenDiff}
          onRemoveWorktree={(worktreePath) => {
            setConfirmState({
              title: '移除工作树？',
              description: worktreePath,
              confirmLabel: '确认移除',
              destructive: true,
              onConfirm: () => {
                void action(() => api.gitRemoveWorktree(repo, worktreePath))
              },
            })
          }}
        />
      )}
      <GitPanelModals
        runner={runner}
        session={session}
        confirmState={confirmState}
        onCloseSession={() => setSession('')}
        onClearConfirm={() => setConfirmState(null)}
      />
    </div>
  )
}
