import { useLayoutEffect, useRef, useState } from 'react'
import { Check, LoaderCircle } from 'lucide-react'
import type { GitFileStatus } from '@aiveos/protocol'
import { useRunnerId } from '../lib/runnerScope'
import { gitChanged, gitDrafts, gitScroll, gitSelected, type GitSelection } from '../lib/gitReview'
import { commitTitleFor, dismissCommitTitle, requestCommitTitle } from '../lib/commitSuggestion'
import { requestComposerInsert } from '../lib/composerBridge'
import { type GitConfirmState, friendlyGitError, gitBtn } from './git/gitStyles'
import { GitChangesGroup, GitCommitFooter } from './git/GitChangesGroup'
import { GitBranchTreeView } from './git/GitBranchTreeView'
import { GitPanelHeader, GitPanelModals } from './git/GitPanelChrome'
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
  const [branch, setBranch] = useState('')
  const [base, setBase] = useState('')
  const [path, setPath] = useState('')
  const [session, setSession] = useState('')
  const [confirmState, setConfirmState] = useState<GitConfirmState | null>(null)
  const [, redraw] = useState(0)
  const list = useRef<HTMLDivElement>(null)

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
      <div role="status" className="flex items-center gap-2 p-4 text-xs">
        <LoaderCircle className="size-4 animate-spin" />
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
        onRefresh={() => gitChanged(runner, repo)}
      />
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
                  className={gitBtn}
                  onClick={() => onOpenDiff(repo, true, { repo, cwd: root, threadId })}
                >
                  全部改动 · {files.length}
                </button>
                {!selecting && staged.length > 0 && (
                  <button
                    type="button"
                    className={gitBtn + ' text-primary'}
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
          {status?.isRepo && (
            <GitCommitFooter
              status={status}
              staged={staged}
              working={working}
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
                  setNotice('已提交 ' + res.hash)
                })
              }
              onAskAgent={() => void ask()}
              onPush={() => {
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
            />
          )}
        </>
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
            }, '已切换到 ' + b)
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
