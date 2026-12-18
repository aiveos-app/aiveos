import { useEffect, useState } from 'react'
import type { FileFindEntry, FileSearchMatch } from '@aiveos/protocol'
import { FileCode2, LoaderCircle, Search } from 'lucide-react'
import { useRunnerApi } from '../lib/api'

interface WorkspaceSearchPanelProps {
  root: string
  onOpenFile: (path: string, name: string, line?: number) => void
}

export default function WorkspaceSearchPanel({ root, onOpenFile }: WorkspaceSearchPanelProps) {
  const api = useRunnerApi()
  const [mode, setMode] = useState<'content' | 'files'>('content')
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [regex, setRegex] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [matches, setMatches] = useState<FileSearchMatch[]>([])
  const [files, setFiles] = useState<FileFindEntry[]>([])
  const [truncated, setTruncated] = useState(false)

  useEffect(() => {
    const trimmed = query.trim()
    if (!root || (mode === 'content' && !trimmed)) {
      setMatches([])
      setFiles([])
      setTruncated(false)
      setError(null)
      setLoading(false)
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setLoading(true)
      setError(null)
      if (mode === 'files') {
        void api
          .findFiles(root, trimmed, 100, controller.signal)
          .then((res) => {
            if (controller.signal.aborted) return
            setFiles(res.data)
            setTruncated(res.truncated)
          })
          .catch((err) => {
            if (controller.signal.aborted) return
            const msg = err instanceof Error ? err.message : '搜索文件失败'
            setError(
              msg === 'path_not_allowed' || msg === 'not_found'
                ? '当前执行机版本尚未支持工作区搜索，请先在「设置 → 更新」升级该执行机。'
                : msg,
            )
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false)
          })
      } else {
        void api
          .searchFiles(root, trimmed, { caseSensitive, regex, limit: 150 }, controller.signal)
          .then((res) => {
            if (controller.signal.aborted) return
            setMatches(res.data)
            setTruncated(res.truncated)
          })
          .catch((err) => {
            if (controller.signal.aborted) return
            const msg = err instanceof Error ? err.message : '搜索内容失败'
            setError(
              msg === 'path_not_allowed' || msg === 'not_found'
                ? '当前执行机版本尚未支持工作区搜索，请先在「设置 → 更新」升级该执行机。'
                : msg,
            )
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false)
          })
      }
    }, 220)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [api, caseSensitive, mode, query, regex, root])

  if (!root) {
    return <div className="p-3 text-xs text-muted-foreground">请先选择工作目录</div>
  }

  return (
    <div className="flex h-full min-h-0 flex-col text-xs">
      <div className="space-y-1.5 border-b border-border p-2.5">
        <div className="flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 focus-within:border-primary">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={mode === 'content' ? '搜索工作区代码内容…' : '模糊搜索工作区文件名…'}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none"
          />
          {loading && <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
        </div>
        <div className="flex items-center justify-between gap-1 text-[11px]">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setMode('content')}
              className={`rounded px-2 py-0.5 font-medium ${
                mode === 'content' ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              内容
            </button>
            <button
              type="button"
              onClick={() => setMode('files')}
              className={`rounded px-2 py-0.5 font-medium ${
                mode === 'files' ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              文件名
            </button>
          </div>
          {mode === 'content' && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="区分大小写"
                aria-pressed={caseSensitive}
                onClick={() => setCaseSensitive((v) => !v)}
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                  caseSensitive
                    ? 'border-primary bg-primary/15 text-primary'
                    : 'border-border text-muted-foreground hover:text-foreground'
                }`}
              >
                Aa
              </button>
              <button
                type="button"
                title="正则表达式"
                aria-pressed={regex}
                onClick={() => setRegex((v) => !v)}
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                  regex
                    ? 'border-primary bg-primary/15 text-primary'
                    : 'border-border text-muted-foreground hover:text-foreground'
                }`}
              >
                .*
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="border-b border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
          {error}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {mode === 'files' ? (
          files.length === 0 ? (
            <div className="p-3 text-center text-muted-foreground/70">
              {loading ? '搜索中…' : query.trim() ? '没有匹配的文件' : '输入关键词筛选文件'}
            </div>
          ) : (
            <div className="divide-y divide-border/40">
              {files.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => onOpenFile(entry.path, entry.name)}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-secondary/60"
                >
                  <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-foreground">{entry.name}</span>
                    <span className="block truncate font-mono text-[10px] text-muted-foreground">
                      {entry.relativePath}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )
        ) : matches.length === 0 ? (
          <div className="p-3 text-center text-muted-foreground/70">
            {loading ? '搜索中…' : query.trim() ? '没有找到匹配内容' : '输入关键词搜索代码内容'}
          </div>
        ) : (
          <div className="divide-y divide-border/40">
            {matches.map((m, idx) => {
              const name = m.relativePath.slice(m.relativePath.lastIndexOf('/') + 1)
              return (
                <button
                  key={`${m.path}:${m.line}:${m.column}:${idx}`}
                  type="button"
                  onClick={() => onOpenFile(m.path, name, m.line)}
                  className="block w-full px-2.5 py-1.5 text-left hover:bg-secondary/60"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px] font-medium text-foreground">{m.relativePath}</span>
                    <span className="shrink-0 font-mono text-[10px] text-primary">:{m.line}</span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{m.text.trim()}</div>
                </button>
              )
            })}
          </div>
        )}
        {truncated && (
          <div className="border-t border-border px-2.5 py-1.5 text-center text-[10px] text-muted-foreground">
            结果已截断，请输入更精确的关键词
          </div>
        )}
      </div>
    </div>
  )
}
