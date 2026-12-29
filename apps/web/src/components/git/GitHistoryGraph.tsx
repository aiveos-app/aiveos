import { type CSSProperties, type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudDownload,
  FileDiff,
  GitBranch,
  LoaderCircle,
  RefreshCw,
  Tag,
} from 'lucide-react'
import type { GitCommitDiffResponse, GitCommitRef, GitLogCommit, GitStatusResponse } from '@aiveos/protocol'
import { useRunnerApi } from '../../lib/api'
import { type GitSelection, useGitRefresh } from '../../lib/gitReview'
import { friendlyGitError, gitIcon } from './gitStyles'

const PAGE_SIZE = 30
const MAX_CACHED_DETAILS = 40

function formatRelativeTime(ms: number): string {
  if (!ms) return ''
  const diff = Math.max(0, Date.now() - ms)
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function statusBadgeColor(status: string): string {
  if (status === 'D') return 'text-destructive'
  if (status === 'A') return 'text-success'
  if (status === 'R' || status === 'C') return 'text-sky-600 dark:text-sky-400'
  return 'text-amber-600 dark:text-amber-400'
}

function CommitRefBadges({ refs }: { refs: GitCommitRef[] }) {
  if (!refs.length) return null
  return (
    <span className="flex shrink-0 items-center gap-1">
      {refs.slice(0, 3).map((r) => {
        if (r.kind === 'head') {
          return (
            <span
              key={`head:${r.name}`}
              title={`当前分支 ${r.name}`}
              className="inline-flex max-w-[92px] items-center gap-0.5 truncate rounded-full border border-primary/50 bg-primary/15 px-1.5 py-px text-[10px] font-medium leading-tight text-primary"
            >
              <span className="size-1.5 shrink-0 rounded-full bg-primary" />
              <span className="truncate">{r.name}</span>
            </span>
          )
        }
        if (r.kind === 'remote') {
          return (
            <span
              key={`remote:${r.name}`}
              title={`远程分支 ${r.name}`}
              className="inline-flex size-4 items-center justify-center rounded-full border border-violet-500/40 bg-violet-500/15 text-violet-500"
            >
              <Cloud className="size-2.5" />
            </span>
          )
        }
        if (r.kind === 'tag') {
          return (
            <span
              key={`tag:${r.name}`}
              title={`标签 ${r.name}`}
              className="inline-flex max-w-[76px] items-center gap-0.5 truncate rounded-full border border-amber-500/40 bg-amber-500/12 px-1.5 py-px text-[10px] leading-tight text-amber-600 dark:text-amber-400"
            >
              <Tag className="size-2.5 shrink-0" />
              <span className="truncate">{r.name}</span>
            </span>
          )
        }
        return (
          <span
            key={`branch:${r.name}`}
            title={`分支 ${r.name}`}
            className="inline-flex max-w-[84px] items-center gap-0.5 truncate rounded-full border border-border bg-secondary px-1.5 py-px text-[10px] leading-tight text-muted-foreground"
          >
            <GitBranch className="size-2.5 shrink-0" />
            <span className="truncate">{r.name}</span>
          </span>
        )
      })}
    </span>
  )
}

export function GitHistoryGraph({
  repo,
  root,
  threadId,
  status,
  busy,
  open,
  fillHeight = false,
  sectionRef,
  sectionStyle,
  onToggleOpen,
  onFetch,
  onPull,
  onPush,
  onRefreshAll,
  onOpenDiff,
}: {
  repo: string
  root: string
  threadId?: string
  status?: GitStatusResponse
  busy?: boolean
  open: boolean
  fillHeight?: boolean
  sectionRef?: RefObject<HTMLElement | null>
  sectionStyle?: CSSProperties
  onToggleOpen: () => void
  onFetch?: () => void
  onPull?: () => void
  onPush?: () => void
  onRefreshAll?: () => void
  onOpenDiff: (path: string, directory: boolean, git: GitSelection) => void
}) {
  const api = useRunnerApi()
  const [allBranches, setAllBranches] = useState(false)
  const [commits, setCommits] = useState<GitLogCommit[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [expandedHash, setExpandedHash] = useState<string | null>(null)
  const [detailLoading, setDetailLoading] = useState<string | null>(null)
  const [details, setDetails] = useState<Record<string, GitCommitDiffResponse>>({})
  const serial = useRef(0)

  const loadLog = useCallback(
    async (opts?: { append?: boolean; skip?: number }) => {
      if (!repo) return
      const id = ++serial.current
      if (opts?.append) setLoadingMore(true)
      else setLoading(true)
      setError('')
      try {
        const res = await api.gitLog(repo, { limit: PAGE_SIZE, skip: opts?.skip ?? 0, all: allBranches })
        if (id !== serial.current) return
        setCommits((prev) => (opts?.append ? [...prev, ...res.commits] : res.commits))
        setHasMore(res.hasMore)
      } catch (e) {
        if (id === serial.current) setError(friendlyGitError(e))
      } finally {
        if (id === serial.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [allBranches, api, repo],
  )

  useEffect(() => {
    if (!open) return
    void loadLog()
    return () => {
      serial.current++
    }
  }, [loadLog, open])

  useGitRefresh(open ? repo : undefined, () => {
    void loadLog()
  })

  const toggleCommit = async (commit: GitLogCommit) => {
    if (expandedHash === commit.hash) {
      setExpandedHash(null)
      return
    }
    setExpandedHash(commit.hash)
    if (details[commit.hash]) return
    setDetailLoading(commit.hash)
    try {
      const res = await api.gitCommitDiff(repo, commit.hash)
      setDetails((prev) => {
        const keys = Object.keys(prev)
        const next = { ...prev }
        if (keys.length >= MAX_CACHED_DETAILS) delete next[keys[0]]
        next[commit.hash] = res
        return next
      })
    } catch (e) {
      setError(friendlyGitError(e))
    } finally {
      setDetailLoading((curr) => (curr === commit.hash ? null : curr))
    }
  }

  return (
    <section
      ref={sectionRef}
      style={open && !fillHeight ? sectionStyle : undefined}
      aria-label="提交历史图表"
      className={`flex min-h-0 flex-col border-t border-border ${open ? (fillHeight ? 'flex-1' : 'shrink-0') : 'shrink-0'}`}
    >
      <div className="flex h-7 shrink-0 items-center gap-0.5 px-1.5 select-none">
        <button
          type="button"
          onClick={onToggleOpen}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11px] font-semibold tracking-wide text-muted-foreground hover:text-foreground"
        >
          {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
          <span>图表</span>
          {commits.length > 0 && (
            <span className="font-normal opacity-75">
              ({commits.length}
              {hasMore ? '+' : ''})
            </span>
          )}
        </button>
        {open && (
          <>
            <button
              type="button"
              onClick={() => setAllBranches((v) => !v)}
              title={allBranches ? '当前显示全部分支提交，点击切回当前分支' : '当前显示当前分支提交，点击查看全部分支'}
              className={`inline-flex h-5 items-center gap-1 rounded px-1.5 text-[11px] transition-colors ${
                allBranches
                  ? 'bg-primary/15 font-medium text-primary'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
              }`}
            >
              <GitBranch className="size-3" />
              <span>{allBranches ? '全部' : '自动'}</span>
            </button>
            {onFetch && (
              <button
                type="button"
                title="获取远端更新 (git fetch --all --prune)"
                aria-label="获取远端更新"
                disabled={busy}
                className={gitIcon}
                onClick={onFetch}
              >
                <CloudDownload className="size-3" />
              </button>
            )}
            {onPull && (
              <button
                type="button"
                title={
                  status?.upstream
                    ? `拉取 ${status.upstream}${status.behind > 0 ? ` (↓${status.behind})` : ''}`
                    : '当前分支未关联远程上游分支'
                }
                aria-label="拉取"
                disabled={busy || !status?.upstream}
                className={`${gitIcon} ${status?.behind ? 'w-auto gap-0.5 px-1 text-primary' : ''}`}
                onClick={onPull}
              >
                <ArrowDown className="size-3" />
                {status && status.behind > 0 && <span className="text-[10px] font-medium">{status.behind}</span>}
              </button>
            )}
            {onPush && (
              <button
                type="button"
                title={
                  status?.upstream
                    ? `推送到 ${status.upstream}${status.ahead > 0 ? ` (↑${status.ahead})` : ''}`
                    : '当前分支未关联远程上游分支'
                }
                aria-label="推送"
                disabled={busy || !status?.upstream}
                className={`${gitIcon} ${status?.ahead ? 'w-auto gap-0.5 px-1 text-primary' : ''}`}
                onClick={onPush}
              >
                <ArrowUp className="size-3" />
                {status && status.ahead > 0 && <span className="text-[10px] font-medium">{status.ahead}</span>}
              </button>
            )}
            <button
              type="button"
              title="刷新提交历史"
              aria-label="刷新提交历史"
              disabled={loading || busy}
              className={gitIcon}
              onClick={() => {
                onRefreshAll?.()
                void loadLog()
              }}
            >
              <RefreshCw className={`size-3 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </>
        )}
      </div>

      {open && (
        <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
          {error && <p className="px-2 py-1 text-[11px] text-destructive">{error}</p>}
          {loading && !commits.length ? (
            <div className="flex items-center gap-1.5 px-2.5 py-3 text-[11px] text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />
              正在加载提交记录…
            </div>
          ) : commits.length === 0 ? (
            <p className="px-2.5 py-3 text-[11px] text-muted-foreground">暂无提交记录</p>
          ) : (
            <div className="space-y-0">
              {commits.map((commit, idx) => {
                const isFirst = idx === 0
                const isLast = idx === commits.length - 1
                const isHead = commit.refs.some((r) => r.kind === 'head') || isFirst
                const isMerge = commit.parents.length > 1
                const expanded = expandedHash === commit.hash
                const detail = details[commit.hash]
                const loadingThis = detailLoading === commit.hash
                return (
                  <div key={commit.hash}>
                    <button
                      type="button"
                      onClick={() => void toggleCommit(commit)}
                      title={`${commit.shortHash} · ${commit.subject}\n${commit.author} · ${new Date(commit.committedAt).toLocaleString()}`}
                      className={`group flex min-h-10 w-full items-center gap-1.5 rounded-md px-1 text-left transition-colors md:h-[26px] md:min-h-0 ${
                        expanded ? 'bg-primary/12' : 'hover:bg-secondary/60'
                      }`}
                    >
                      {/* Compact VS Code-style timeline rail */}
                      <span className="relative flex h-full w-4 shrink-0 items-center justify-center self-stretch">
                        {!isFirst && (
                          <span className="absolute top-0 bottom-1/2 left-1/2 w-[1.5px] -translate-x-1/2 bg-primary/45" />
                        )}
                        {!isLast && (
                          <span className="absolute top-1/2 bottom-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-primary/45" />
                        )}
                        <span
                          className={`relative z-10 rounded-full ${
                            isHead
                              ? 'size-2.5 border-2 border-primary bg-background'
                              : isMerge
                                ? 'size-2.5 border-2 border-amber-500 bg-background'
                                : 'size-[7px] bg-primary'
                          }`}
                        />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-xs text-foreground md:text-[12px]">
                        <span className={isHead ? 'font-medium' : 'font-normal'}>
                          {commit.subject || '(无提交说明)'}
                        </span>
                        {commit.author && (
                          <span className="ml-1.5 text-[11px] text-muted-foreground/75">{commit.author}</span>
                        )}
                      </span>
                      <CommitRefBadges refs={commit.refs} />
                    </button>

                    {expanded && (
                      <div className="my-1 ml-4 rounded-md border border-border/80 bg-secondary/25 p-2 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                          <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                            {commit.shortHash}
                          </span>
                          <span>{commit.author}</span>
                          <span>·</span>
                          <span>{formatRelativeTime(commit.committedAt)}</span>
                          <button
                            type="button"
                            onClick={() =>
                              onOpenDiff(repo, true, {
                                repo,
                                cwd: root,
                                threadId,
                                commit: commit.hash,
                                commitSubject: commit.subject,
                              })
                            }
                            className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/12"
                          >
                            <FileDiff className="size-3" />
                            完整改动
                          </button>
                        </div>
                        {detail?.body && (
                          <pre className="mt-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap break-words font-sans text-[11px] text-muted-foreground">
                            {detail.body}
                          </pre>
                        )}
                        <div className="mt-1.5 space-y-0.5">
                          {loadingThis ? (
                            <div className="flex items-center gap-1 py-1 text-muted-foreground">
                              <LoaderCircle className="size-3 animate-spin" />
                              加载改动文件…
                            </div>
                          ) : detail?.files.length ? (
                            detail.files.map((file) => {
                              const slash = file.path.lastIndexOf('/')
                              const name = file.path.slice(slash + 1)
                              const dir = slash >= 0 ? file.path.slice(0, slash) : ''
                              const fullPath = `${repo.replace(/[\\/]+$/, '')}/${file.path}`
                              return (
                                <button
                                  key={`${file.status}:${file.path}`}
                                  type="button"
                                  title={file.path}
                                  onClick={() =>
                                    onOpenDiff(fullPath, false, {
                                      repo,
                                      cwd: root,
                                      threadId,
                                      commit: commit.hash,
                                      commitSubject: commit.subject,
                                      relative: file.path,
                                    })
                                  }
                                  className="flex h-6 w-full items-center gap-1.5 rounded px-1 text-left text-[11px] hover:bg-secondary/70"
                                >
                                  <span className="truncate text-foreground">{name}</span>
                                  {dir && (
                                    <span className="min-w-0 flex-1 truncate text-muted-foreground/75">{dir}</span>
                                  )}
                                  {!dir && <span className="flex-1" />}
                                  <span
                                    className={`shrink-0 font-mono text-[10px] font-semibold ${statusBadgeColor(file.status)}`}
                                  >
                                    {file.status}
                                  </span>
                                </button>
                              )
                            })
                          ) : (
                            <div className="py-0.5 text-muted-foreground">无文件改动</div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
              {hasMore && (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadLog({ append: true, skip: commits.length })}
                  className="mt-1 flex h-7 w-full items-center justify-center gap-1 rounded-md text-[11px] text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50"
                >
                  {loadingMore && <LoaderCircle className="size-3 animate-spin" />}
                  加载更多提交
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
