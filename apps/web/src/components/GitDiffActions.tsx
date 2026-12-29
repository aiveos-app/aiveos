import { useState } from 'react'
import { useRunnerApi } from '../lib/api'
import { useRunnerId } from '../lib/runnerScope'
import { gitChanged, scopeLabel, type GitSelection } from '../lib/gitReview'
import { requestComposerInsert } from '../lib/composerBridge'

export default function GitDiffActions({ git, diff, back }: { git: GitSelection; diff: string; back?: () => void }) {
  const api = useRunnerApi(),
    runnerId = useRunnerId()
  const [busy, setBusy] = useState(false),
    [feedback, setFeedback] = useState('')
  const { relative, repo, range, commit, commitSubject } = git
  const staged = range === 'staged'
  const isHistorical = Boolean(commit)
  const act = async () => {
    if (!relative || busy || isHistorical) return
    setBusy(true)
    setFeedback('')
    try {
      if (staged) await api.gitUnstage(repo, git.renamedFrom ? [relative, git.renamedFrom] : [relative])
      else await api.gitStage(repo, [relative])
      gitChanged(runnerId, repo)
      back?.()
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }
  const ask = () => {
    const sent = requestComposerInsert({
      runnerId,
      cwd: git.threadId ? undefined : git.cwd || repo,
      threadId: git.threadId,
      text:
        '请审查以下' +
        scopeLabel(range, commit) +
        '差异，指出潜在问题和修改建议，不执行提交。' +
        (diff.length > 24000 ? '（内容已截断）' : '') +
        '\n\n' +
        diff.slice(0, 24000),
    })
    setFeedback(sent ? '已插入会话，核对后发送' : '已保存，打开对应会话后可发送')
  }
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-y border-border bg-card px-3 py-1 text-xs">
      <strong className="mr-auto truncate">
        {scopeLabel(range, commit)}
        <span className="ml-2 hidden font-normal text-muted-foreground lg:inline">
          {isHistorical
            ? commitSubject || '历史提交差异'
            : staged
              ? 'HEAD → 暂存区'
              : range
                ? '暂存区 → 工作文件'
                : 'HEAD → 工作文件'}
        </span>
      </strong>
      {feedback && (
        <span role="status" className="break-all">
          {feedback}
        </span>
      )}
      <button
        type="button"
        className="min-h-11 rounded-lg px-2 hover:bg-secondary disabled:opacity-50 md:min-h-8"
        onClick={ask}
        disabled={!diff.trim()}
      >
        请 Agent 审查
      </button>
      {relative && !isHistorical && (
        <button
          type="button"
          className="min-h-11 rounded-lg bg-primary px-3 font-medium text-primary-foreground disabled:opacity-40 md:min-h-8"
          disabled={busy || !diff.trim()}
          onClick={() => void act()}
        >
          {staged ? '取消暂存' : '暂存文件'}
        </button>
      )}
    </div>
  )
}
