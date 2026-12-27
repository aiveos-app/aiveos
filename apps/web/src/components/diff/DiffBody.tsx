import { useCallback, useContext, useMemo, useState } from 'react'
import { MessageSquarePlus, Send, X } from 'lucide-react'
import { PreviewContext } from '../../lib/preview'
import { useRunnerId } from '../../lib/runnerScope'
import { useRunnerApi } from '../../lib/api'
import { gitChanged, type GitSelection } from '../../lib/gitReview'
import type { FileRef } from '../../lib/fileLink'
import { formatDiffReviewPrompt, requestComposerInsert } from '../../lib/composerBridge'
import { type DiffLine, lineClass, parseDiffLines, resolveDiffFilePath } from './diffParser'

export function DiffBody({
  changesOnly = false,
  git,
  text,
  filePath,
  root,
  desktop = false,
  onOpenFile,
}: {
  changesOnly?: boolean
  git?: GitSelection
  text: string
  filePath?: string
  root?: string
  desktop?: boolean
  onOpenFile?: (ref: FileRef) => void
}) {
  const runnerId = useRunnerId()
  const api = useRunnerApi()
  const source = useContext(PreviewContext)
  const threadId = git?.threadId ?? source?.threadId
  const [extend, setExtend] = useState(false)
  const [staging, setStaging] = useState(false)
  const lines = useMemo<DiffLine[]>(() => parseDiffLines(text), [text])
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null)
  const [comment, setComment] = useState('')
  const [feedback, setFeedback] = useState<string | null>(null)

  const stageHunk = async (i: number) => {
    if (!git?.relative || staging) return
    const end = lines.findIndex((l, n) => n > i && l.kind === 'hunk')
    const hunk =
      lines
        .slice(i, end < 0 ? undefined : end)
        .map((l) => l.text)
        .join('\n') + '\n'
    setStaging(true)
    try {
      await api.gitStageHunk(git.repo, git.relative, hunk)
      gitChanged(runnerId, git.repo)
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : '暂存失败')
    } finally {
      setStaging(false)
    }
  }

  const hasHunks = lines.some((line) => line.kind === 'hunk')
  const selectable = Boolean(filePath)
  const selMin = selection ? Math.min(selection.start, selection.end) : -1
  const selMax = selection ? Math.max(selection.start, selection.end) : -1

  const handleLineClick = useCallback(
    (index: number, shiftKey: boolean) => {
      if (!selectable) return
      const line = lines[index]
      if (!line || line.kind === 'meta' || line.kind === 'hunk') return
      setFeedback(null)
      setSelection((prev) => {
        if ((shiftKey || extend) && prev) return { start: prev.start, end: index }
        if (prev && prev.start === index && prev.end === index) return null
        return { start: index, end: index }
      })
    },
    [lines, selectable, extend],
  )

  const submitReview = useCallback(
    (send: boolean) => {
      if (!selection || !filePath || !comment.trim()) return
      const min = Math.min(selection.start, selection.end)
      const max = Math.max(selection.start, selection.end)
      const slice = lines.slice(min, max + 1)
      const startLine = slice.find((l) => l.newLine ?? l.oldLine)?.newLine ?? slice.find((l) => l.oldLine)?.oldLine
      const reversed = [...slice].reverse()
      const endLine = reversed.find((l) => l.newLine ?? l.oldLine)?.newLine ?? reversed.find((l) => l.oldLine)?.oldLine
      const prompt = formatDiffReviewPrompt({
        path: filePath,
        startLine,
        endLine,
        snippet: slice.map((l) => l.text).join('\n'),
        comment,
      })
      const delivered = requestComposerInsert({
        text: prompt,
        send,
        runnerId,
        cwd: threadId ? undefined : (git?.cwd ?? root),
        threadId,
      })
      setComment('')
      setSelection(null)
      setExtend(false)
      setFeedback(
        delivered ? (send ? '已发送审查意见给 Agent' : '已插入当前对话输入框') : '已保存审查意见，打开对应会话后可发送',
      )
    },
    [selection, filePath, comment, lines, runnerId, git, root, threadId],
  )

  if (!text.trim()) {
    return <div className="px-3 py-2 text-[12px] text-muted-foreground/70">（无差异内容）</div>
  }

  return (
    <div>
      {feedback && (
        <div className="flex items-center justify-between border-b border-border bg-primary/10 px-3 py-1.5 text-xs text-primary">
          <span>{feedback}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setFeedback(null)}
            className="rounded p-0.5 hover:bg-primary/15"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <div
        className={
          desktop
            ? 'scroll-x font-mono text-xs leading-[1.7]'
            : git
              ? 'scroll-x font-mono text-xs leading-5'
              : 'scroll-x max-h-96 font-mono text-[11px] leading-[1.5]'
        }
      >
        {lines.map((line, i) => {
          const isCodeLine = line.kind !== 'meta' && line.kind !== 'hunk'
          const isSelected = selMin !== -1 && i >= selMin && i <= selMax
          // Filter only while rendering. Hunk patches and review ranges always use the original indices.
          if (
            hasHunks &&
            line.kind === 'meta' &&
            /^(index |--- |\+\+\+ |diff --git |new file mode |deleted file mode )/.test(line.text)
          )
            return null
          if (hasHunks && changesOnly && line.kind === 'context' && !isSelected) return null
          const lineNum = line.newLine ?? line.oldLine
          return (
            <div key={i}>
              <div
                className={`group/line flex items-stretch ${lineClass[line.kind]} ${
                  isSelected ? 'ring-1 ring-inset ring-primary/60 bg-primary/15!' : ''
                }`}
              >
                {selectable && (
                  <button
                    type="button"
                    disabled={!isCodeLine}
                    title={isCodeLine ? (desktop ? '点击批注此行（Shift+点击选择多行）' : '批注此行') : undefined}
                    onClick={(e) => handleLineClick(i, e.shiftKey)}
                    className={`flex w-12 shrink-0 select-none items-center justify-end gap-1 border-r border-border/40 px-1.5 text-right text-[10px] text-muted-foreground/70 ${
                      isCodeLine ? 'cursor-pointer hover:bg-primary/15 hover:text-primary' : 'cursor-default'
                    }`}
                  >
                    {isCodeLine && (
                      <MessageSquarePlus
                        aria-hidden="true"
                        className="size-3 shrink-0 opacity-0 transition-opacity group-hover/line:opacity-100"
                      />
                    )}
                    <span className="tabular-nums">{lineNum ?? ''}</span>
                  </button>
                )}
                <div
                  onClick={selectable && isCodeLine ? (e) => handleLineClick(i, e.shiftKey) : undefined}
                  onDoubleClick={
                    onOpenFile && filePath && lineNum
                      ? () => onOpenFile({ path: resolveDiffFilePath(filePath, root), line: lineNum })
                      : undefined
                  }
                  className={`min-w-0 flex-1 whitespace-pre px-3 ${git && isCodeLine && !desktop ? (isSelected || extend ? 'min-h-11 py-3' : 'min-h-6 py-0.5') : ''} ${selectable && isCodeLine ? 'cursor-pointer' : ''}`}
                >
                  {line.text || ' '}
                  {line.kind === 'hunk' &&
                    git?.range === 'working' &&
                    git.relative &&
                    !git.untracked &&
                    !git.deleted && (
                      <button
                        type="button"
                        disabled={staging}
                        className="ml-2 min-h-11 rounded-md border border-border bg-background px-2 font-sans text-xs md:min-h-7"
                        onClick={() => void stageHunk(i)}
                      >
                        暂存此块
                      </button>
                    )}
                </div>
              </div>
              {selection && i === selMax && filePath && (
                <div className="border-y border-primary/40 bg-card px-3 py-2.5 font-sans text-xs text-foreground">
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span>
                      {!desktop && (
                        <button
                          type="button"
                          aria-pressed={extend}
                          className="min-h-11 rounded-lg border border-border px-2"
                          onClick={() => setExtend(!extend)}
                        >
                          {extend ? '点选结束行' : '选择多行'}
                        </button>
                      )}
                      批注 <code className="font-mono text-foreground">{filePath}</code>
                      {lines[selMin]?.newLine || lines[selMin]?.oldLine
                        ? ` · L${lines[selMin]?.newLine ?? lines[selMin]?.oldLine}${
                            selMax > selMin && (lines[selMax]?.newLine ?? lines[selMax]?.oldLine)
                              ? `-L${lines[selMax]?.newLine ?? lines[selMax]?.oldLine}`
                              : ''
                          }`
                        : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelection(null)
                        setExtend(false)
                        setComment('')
                      }}
                      className="grid size-11 shrink-0 place-items-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground md:size-6"
                      aria-label="取消批注"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                  <textarea
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && comment.trim()) {
                        e.preventDefault()
                        submitReview(true)
                      } else if (e.key === 'Escape') {
                        setSelection(null)
                        setExtend(false)
                      }
                    }}
                    rows={2}
                    placeholder={desktop ? '输入修改意见，Ctrl/⌘+Enter 直接发送给 Agent…' : '输入修改意见…'}
                    className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-1.5 text-base md:text-xs text-foreground outline-none focus:border-primary"
                  />
                  <div className="mt-2 flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={!comment.trim()}
                      onClick={() => submitReview(false)}
                      className="rounded-md border border-border bg-secondary min-h-11 px-2.5 py-1 text-xs md:min-h-7 md:text-[11px] font-medium text-foreground hover:bg-secondary/80 disabled:opacity-40"
                    >
                      插入输入框
                    </button>
                    <button
                      type="button"
                      disabled={!comment.trim()}
                      onClick={() => submitReview(true)}
                      className="inline-flex items-center gap-1 rounded-md bg-primary min-h-11 px-2.5 py-1 text-xs md:min-h-7 md:text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
                    >
                      <Send className="size-3" />
                      发送给 Agent
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
