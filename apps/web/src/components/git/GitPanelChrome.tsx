import { ChevronLeft, FolderGit2, GitBranch, RefreshCw } from 'lucide-react'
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
  onRefresh: () => void
}) {
  return (
    <div className="shrink-0 border-b border-border px-2 py-1.5">
      <div className="flex items-center gap-1">
        <button
          type="button"
          title="分支管理"
          onClick={onToggleBranch}
          className={gitBtn + ' min-w-0 flex-1 justify-start'}
        >
          {mode === 'changes' ? <GitBranch className="size-4 shrink-0" /> : <ChevronLeft className="size-4" />}
          <span className="truncate">{mode === 'changes' ? status?.branch || 'HEAD' : '返回改动'}</span>
        </button>
        <button
          type="button"
          className={gitIcon}
          title="工作树"
          aria-label="工作树"
          aria-pressed={mode === 'tree'}
          onClick={onToggleTree}
        >
          <FolderGit2 className="size-4" />
        </button>
        <button type="button" title="刷新 Git 状态" disabled={busy || loading} className={gitIcon} onClick={onRefresh}>
          <RefreshCw className={'size-4 ' + (loading ? 'animate-spin' : '')} />
        </button>
      </div>
      <p className="truncate px-2 pb-1 text-xs text-muted-foreground" title={repo}>
        {runnerName && runnerName + ' / '}
        {repo.split(/[\\/]/).filter(Boolean).at(-1)}{' '}
        {status?.upstream ? ' · ↑' + status.ahead + ' ↓' + status.behind : ' · 未关联上游'}
      </p>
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
            navigate(runnerPath('/chat/' + encodeURIComponent(s.id), runner))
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
