import { useState, useMemo, useEffect, useCallback, lazy, Suspense } from 'react'
import { Dialog } from 'radix-ui'
import { ArrowLeft, Globe, Files, GitCommitHorizontal, MessageSquarePlus, X } from 'lucide-react'
import type { AgentItem } from '@aiveos/protocol'
import { useRunnerApi } from '../lib/api'
import { useRunnerId } from '../lib/runnerScope'
import { gitChanged, useGitRefresh, type GitSelection } from '../lib/gitReview'
import { requestComposerInsert } from '../lib/composerBridge'
import { collectCommitTitle } from '../lib/commitSuggestion'
import { openMobilePreview } from '../lib/preview'
import { turnReview } from '../lib/turnReview'
import { useWorkbenchStoreApi } from '../lib/workbench'
import GitDiffActions from './GitDiffActions'
import { UnifiedDiff } from './DiffView'
const GitPanel = lazy(() => import('./GitPanel'))

type ReviewProps = {
  cwd: string
  threadId: string
  desktop: boolean
  items: AgentItem[]
  hasDiff: boolean
  showDiff: () => void
}
const button =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium hover:bg-secondary disabled:opacity-50 md:min-h-8'

export default function TurnReview({ cwd, threadId, desktop, items, hasDiff, showDiff }: ReviewProps) {
  const runnerId = useRunnerId(),
    api = useRunnerApi(),
    workbench = useWorkbenchStoreApi()
  const { files, target, passed, failed, unknown } = useMemo(() => turnReview(items), [items])
  const [review, setReview] = useState<{ repo: string; all: boolean }>()
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [adopt, setAdopt] = useState('')
  useEffect(() => {
    const repo = collectCommitTitle(runnerId, threadId, items)
    if (repo) {
      gitChanged(runnerId, repo)
      setAdopt(repo)
    }
  }, [runnerId, threadId, items])
  const changed = hasDiff || files.length > 0
  if (!changed && !target && !adopt) return null
  const openGit = async (all: boolean) => {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      const { isRepo, repoRoot: repo } = await api.gitStatus(cwd)
      if (!isRepo) throw new Error('当前目录没有 Git 仓库。')
      if (!desktop) {
        setReview({ repo, all })
        return
      }
      const store = workbench.getState()
      store.setExplorerLocation(true, runnerId, cwd)
      store.setSidebarTab('git')
      if (all)
        store.openDiffTab(
          { runnerId, path: repo, directory: true, git: { repo, cwd, threadId } },
          { inSecondary: true },
        )
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法读取仓库，请检查执行机连接。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-label="本轮验收" className="@container mt-3 rounded-xl border border-border bg-card p-3 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
        <strong className="font-semibold text-foreground">{adopt ? '提交信息建议' : '本轮验收'}</strong>
        {files.length > 0 && <span title={files.join('、')}>本轮修改 {files.length} 个文件</span>}
        {changed && (
          <span className={failed ? 'text-destructive' : ''}>
            {passed + failed + unknown
              ? [
                  passed ? passed + ' 条测试命令通过' : '',
                  failed ? failed + ' 条测试命令失败' : '',
                  unknown ? unknown + ' 条测试命令结果未知' : '',
                ]
                  .filter(Boolean)
                  .join(' ')
              : '暂无测试结果'}
          </span>
        )}
      </div>
      {changed && <p className="mt-1.5 text-muted-foreground">提交范围以仓库当前暂存区为准。</p>}
      <div className="mt-2 grid grid-cols-2 gap-1.5 @md:flex @md:flex-wrap">
        {target && (
          <button
            type="button"
            className={button}
            onClick={() =>
              desktop
                ? workbench.getState().openPreviewTab({ runnerId, cwd, threadId, target }, { inSecondary: true })
                : openMobilePreview(runnerId, target, { cwd, threadId })
            }
          >
            <Globe className="size-3.5" />
            查看效果
          </button>
        )}
        {changed && (
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => (hasDiff ? showDiff() : void openGit(true))}
          >
            <Files className="size-3.5" />
            {hasDiff ? '审查本轮改动' : '审查仓库改动'}
          </button>
        )}
        {!adopt && (
          <button
            type="button"
            className={button}
            onClick={() =>
              requestComposerInsert({ runnerId, threadId, text: '请在本轮结果基础上继续修改，具体要求如下。\n' })
            }
          >
            <MessageSquarePlus className="size-3.5" />
            继续修改
          </button>
        )}
        {(changed || adopt) && (
          <button type="button" className={button} disabled={busy} onClick={() => void openGit(false)}>
            <GitCommitHorizontal className="size-3.5" />
            {adopt ? '前往 Git 核对建议' : '核对并提交'}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      )}
      {review && <ReviewDialog {...review} cwd={cwd} threadId={threadId} close={() => setReview(undefined)} />}
    </section>
  )
}

function ReviewDialog({
  repo,
  cwd,
  threadId,
  all,
  close,
}: {
  repo: string
  cwd: string
  threadId: string
  all: boolean
  close: () => void
}) {
  const [view, setView] = useState<{ path: string; git: GitSelection } | null>(
    all ? { path: repo, git: { repo, cwd, threadId } } : null,
  )
  const api = useRunnerApi()
  const [result, setResult] = useState<{ diff: string; error?: string }>()
  const [revision, reload] = useState(0)
  const refresh = useCallback(() => reload((n) => n + 1), [])
  useGitRefresh(view?.git.repo, refresh)
  useEffect(() => {
    setResult(undefined)
    if (!view) return
    let current = true
    const { path, git } = view
    void api.gitDiff(git.repo, path, git.range ? git.range === 'staged' : undefined).then(
      (response) => {
        if (current) setResult(response)
      },
      (e) => {
        if (current) setResult({ diff: '', error: e instanceof Error ? e.message : '无法读取改动' })
      },
    )
    return () => {
      current = false
    }
  }, [api, view, revision])
  const back = () => setView(null)
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex min-h-0 flex-col bg-background text-foreground safe-top safe-bottom"
        >
          <header className="flex shrink-0 items-center gap-2 border-b border-border px-2">
            {view && (
              <button type="button" aria-label="返回改动" className="grid size-11 place-items-center" onClick={back}>
                <ArrowLeft className="size-4" />
              </button>
            )}
            <Dialog.Title className="min-w-0 flex-1 truncate px-2 text-sm font-medium">
              {view ? '审查仓库改动' : '源代码管理'}
            </Dialog.Title>
            <Dialog.Close aria-label="返回会话" className="grid size-11 place-items-center">
              <X className="size-5" />
            </Dialog.Close>
          </header>
          {view ? (
            <>
              <div key={view.path} className="min-h-0 flex-1 overflow-auto">
                {!result ? (
                  <p className="p-4">正在读取改动…</p>
                ) : result.error ? (
                  <p role="alert" className="p-4 text-destructive">
                    {result.error}
                  </p>
                ) : (
                  <UnifiedDiff
                    diff={result.diff}
                    git={view.git}
                    root={view.git.repo}
                    onSwitchFile={(path, git) => setView({ path, git })}
                  />
                )}
              </div>
              {result && !result.error && <GitDiffActions git={view.git} diff={result.diff} back={back} />}
            </>
          ) : (
            <Suspense fallback={<p>正在加载…</p>}>
              <GitPanel
                onDraftReady={close}
                root={cwd}
                threadId={threadId}
                onOpenDiff={(path, _directory, git) => setView({ path, git })}
              />
            </Suspense>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
