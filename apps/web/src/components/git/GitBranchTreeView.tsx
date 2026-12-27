import { Check, MessageSquarePlus } from 'lucide-react'
import type { GitBranchesResponse, GitStatusResponse, GitWorktree } from '@aiveos/protocol'
import type { GitSelection } from '../../lib/gitReview'
import { gitBtn, gitField, gitPrimary } from './gitStyles'

export function GitBranchTreeView({
  mode,
  status,
  branches,
  trees,
  busy,
  branch,
  base,
  path,
  target,
  targetKey,
  onBranchChange,
  onBaseChange,
  onPathChange,
  onCheckout,
  onSubmitForm,
  onStartSession,
  onOpenDiff,
  onRemoveWorktree,
}: {
  mode: 'branch' | 'tree'
  status?: GitStatusResponse
  branches?: GitBranchesResponse
  trees: GitWorktree[]
  busy: boolean
  branch: string
  base: string
  path: string
  target?: { key: string; path?: string; error?: string }
  targetKey: string
  onBranchChange: (value: string) => void
  onBaseChange: (value: string) => void
  onPathChange: (value: string) => void
  onCheckout: (branchName: string) => void
  onSubmitForm: () => void
  onStartSession: (cwd: string) => void
  onOpenDiff: (path: string, directory: boolean, git: GitSelection) => void
  onRemoveWorktree: (worktreePath: string) => void
}) {
  return (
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
            className={gitBtn + ' w-full justify-start truncate'}
            onClick={() => onCheckout(b)}
          >
            {b === status?.branch && <Check className="size-4" />}
            {b}
          </button>
        ))}
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault()
          onSubmitForm()
        }}
      >
        <input
          className={gitField}
          value={branch}
          onChange={(e) => onBranchChange(e.target.value)}
          placeholder={mode === 'tree' ? '新分支或现有分支' : '新分支名称'}
        />
        {mode === 'tree' && (
          <>
            {!branches?.branches.includes(branch.trim()) && (
              <select
                aria-label="基准分支"
                value={base}
                onChange={(e) => onBaseChange(e.target.value)}
                className={gitField}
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
              className={gitField}
              value={path}
              onChange={(e) => onPathChange(e.target.value)}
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
          className={gitPrimary + ' w-full'}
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
              <button type="button" className={gitBtn + ' border border-border'} onClick={() => onStartSession(t.path)}>
                <MessageSquarePlus className="size-4" />
                在此新建会话
              </button>
              <button type="button" className={gitBtn} onClick={() => onOpenDiff(t.path, true, { repo: t.path })}>
                改动
              </button>
              {!t.main && (
                <button
                  type="button"
                  disabled={busy}
                  className={gitBtn + ' text-destructive'}
                  onClick={() => onRemoveWorktree(t.path)}
                >
                  移除
                </button>
              )}
            </div>
          </section>
        ))}
    </div>
  )
}
