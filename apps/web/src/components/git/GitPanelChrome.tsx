import { ArrowUp, ChevronLeft, FolderGit2, GitBranch, RefreshCw } from 'lucide-react'
import type { GitStatusResponse } from '@aiveos/protocol'
import { useNavigate } from 'react-router-dom'
import { runnerPath } from '../../lib/runner'
import { getRunnerSnapshot } from '../../lib/runnerSnapshot'
import { notifySessionCreated } from '../../lib/sessionLists'
import SessionCreationSheet from '../SessionCreationSheet'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog'
import { type GitConfirmState, gitBtn, gitIcon } from './gitStyles'

export function GitPanelHeader({
  mode,
  status,
  repo,
  runnerName,
  busy,
  loading,
  onToggleBranch,
  onToggleTree,
  onPush,
  onRefresh,
}: {
  mode: 'changes' | 'branch' | 'tree'
  status?: GitStatusResponse
  repo: string
  runnerName?: string
  busy: boolean
  loading: boolean
  onToggleBranch: () => void
  onToggleTree: () => void
  onPush?: () => void
  onRefresh: () => void
}) {
  const repoTail = repo.split(/[\\/]/).filter(Boolean).at(-1) || repo
  const syncText = status?.upstream ? `↑${status.ahead} ↓${status.behind}` : ''
  const titleTip = `${runnerName ? `${runnerName} / ` : ''}${repo}${syncText ? ` · ${syncText}` : ''}`

  return (
    <div className="flex shrink-0 items-center gap-0.5 border-b border-border px-1.5 py-1" title={titleTip}>
      <button
        type="button"
        title="分支管理"
        onClick={onToggleBranch}
        className={`${gitBtn} min-w-0 flex-1 justify-start`}
      >
        {mode === 'changes' ? (
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronLeft className="size-3.5 shrink-0" />
        )}
        <span className="truncate font-medium">{mode === 'changes' ? status?.branch || 'HEAD' : '返回改动'}</span>
        {mode === 'changes' && (
          <span className="hidden truncate text-[11px] font-normal text-muted-foreground sm:inline">
            · {repoTail}
            {syncText ? ` ${syncText}` : ''}
          </span>
        )}
      </button>
      {status?.upstream && status.ahead > 0 && onPush && (
        <button
          type="button"
          className={`${gitBtn} shrink-0 text-primary`}
          disabled={busy}
          title={`推送 ${status.ahead} 条提交到 ${status.upstream}`}
          aria-label={`推送 ${status.ahead} 到 ${status.upstream}`}
          onClick={onPush}
        >
          <ArrowUp className="size-3.5" />
          <span className="text-[11px]">{status.ahead}</span>
        </button>
      )}
      <button
        type="button"
        className={gitIcon}
        title="工作树"
        aria-label="工作树"
        aria-pressed={mode === 'tree'}
        onClick={onToggleTree}
      >
        <FolderGit2 className="size-3.5" />
      </button>
      <button
        type="button"
        title="刷新 Git 状态"
        aria-label="刷新 Git 状态"
        disabled={busy || loading}
        className={gitIcon}
        onClick={onRefresh}
      >
        <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
      </button>
    </div>
  )
}

export function GitPanelModals({
  runner,
  session,
  confirmState,
  onCloseSession,
  onClearConfirm,
}: {
  runner: string
  session: string
  confirmState: GitConfirmState | null
  onCloseSession: () => void
  onClearConfirm: () => void
}) {
  const navigate = useNavigate()
  return (
    <>
      {session && (
        <SessionCreationSheet
          mobile
          filter="all"
          cwd={session}
          runner={getRunnerSnapshot()?.data.find((r) => r.id === runner)}
          onClose={onCloseSession}
          onCreated={(s) => {
            notifySessionCreated(runner, s)
            navigate(runnerPath(`/chat/${encodeURIComponent(s.id)}`, runner))
          }}
        />
      )}
      <AlertDialog open={Boolean(confirmState)} onOpenChange={(open) => !open && onClearConfirm()}>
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
                onClearConfirm()
                run?.()
              }}
            >
              {confirmState?.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
