import { useEffect, useState } from 'react'
import { ArrowLeft, Check, Eye, EyeOff, Folder, HardDrive } from 'lucide-react'
import type { FileEntry, Project } from '@aiveos/protocol'
import { useRunnerApi } from '../lib/api'
import { parentPath, workspaceRootFor } from '../lib/workspace'
import { Button } from './ui/button'
import { Input } from './ui/input'
import Sheet from './Sheet'

export default function DirectoryPickerSheet({
  projects,
  initialPath,
  title = '选择工作目录',
  onClose,
  onSelect,
}: {
  projects: Project[]
  initialPath: string
  title?: string
  onClose: () => void
  onSelect: (path: string) => void
}) {
  const api = useRunnerApi()
  const initial = initialPath || projects[0]?.path || ''
  const [current, setCurrent] = useState(initial)
  const [directoryInput, setDirectoryInput] = useState(initial)
  const [entries, setEntries] = useState<FileEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [locations, setLocations] = useState<string[]>([])
  const [resolvedPath, setResolvedPath] = useState('')
  const [showHidden, setShowHidden] = useState(false)

  const parent = parentPath(resolvedPath || current)
  const canGoUp =
    parent !== (resolvedPath || current) && (locations.length > 0 || Boolean(workspaceRootFor(projects, parent)))
  const shortcuts = [
    ...new Map([
      ...projects.map(({ path, name }) => [path, name] as const),
      ...locations.map((path) => [path, path] as const),
    ]),
  ]

  function navigate(path: string) {
    if (path !== current) {
      setLoading(true)
      setResolvedPath('')
    }
    setCurrent(path)
    setDirectoryInput(path)
  }

  useEffect(() => {
    let cancelled = false
    api
      .fileLocations()
      .then(({ data }) => {
        if (!cancelled) setLocations(data)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [api])

  useEffect(() => {
    if (!current) {
      setEntries([])
      setLoading(false)
      return
    }

    let cancelled = false
    setLoading(true)
    setError(null)
    api
      .files(current, showHidden)
      .then(({ data, path }) => {
        if (!cancelled) {
          setEntries(data.filter((entry) => entry.type === 'directory'))
          setResolvedPath(path ?? current)
        }
      })
      .catch((err) => !cancelled && setError((err as Error).message))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [api, current, showHidden])

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="px-4 pt-2 pb-4">
        {shortcuts.length > 0 && (
          <div className="scroll-x -mx-1 mb-3 flex gap-1.5 px-1 pb-1">
            {shortcuts.map(([path, name]) => (
              <button
                key={path}
                type="button"
                onClick={() => navigate(path)}
                className={`shrink-0 rounded-lg border px-3 py-2 text-[12px] whitespace-nowrap ${
                  (resolvedPath || current) === path
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border bg-secondary text-muted-foreground'
                }`}
              >
                {name}
              </button>
            ))}
          </div>
        )}

        <div className="mb-2 flex min-h-12 items-center gap-2 border-y border-border py-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={!canGoUp}
            onClick={() => navigate(parent)}
            className="tap shrink-0 rounded-lg text-muted-foreground"
            aria-label="上一级目录"
          >
            <ArrowLeft className="size-5" />
          </Button>
          <HardDrive className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 break-all font-mono text-[12px] leading-relaxed text-foreground">
            {resolvedPath || current || '选择目录'}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="显示隐藏目录"
            title={showHidden ? '不显示隐藏目录' : '显示隐藏目录'}
            aria-pressed={showHidden}
            onClick={() => {
              setLoading(true)
              setShowHidden((previous) => !previous)
            }}
            className={`tap shrink-0 rounded-lg ${showHidden ? 'bg-secondary text-foreground' : 'text-muted-foreground'}`}
          >
            {showHidden ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
          </Button>
        </div>

        <form
          className="mb-2 flex min-w-0 items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            navigate(directoryInput.trim())
          }}
        >
          <Input
            aria-label="目录路径"
            className="min-w-0 flex-1 font-mono text-xs"
            value={directoryInput}
            onChange={(event) => setDirectoryInput(event.target.value)}
            placeholder="输入目录路径"
          />
          <Button type="submit" variant="secondary" disabled={!directoryInput.trim()}>
            前往
          </Button>
        </form>

        <div className="scroll-y min-h-40 max-h-[45dvh]">
          {error ? (
            <div className="px-3 py-10 text-center text-[12px] text-destructive">{error}</div>
          ) : loading ? (
            <div className="px-3 py-10 text-center text-[12px] text-muted-foreground">读取目录中…</div>
          ) : entries.length === 0 ? (
            <div className="px-3 py-10 text-center text-[12px] text-muted-foreground">没有子文件夹</div>
          ) : (
            <ul className="divide-y divide-border">
              {entries.map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    onClick={() => navigate(entry.path)}
                    className="flex min-h-12 w-full items-center gap-3 px-2 text-left active:bg-secondary"
                  >
                    <Folder className="size-5 shrink-0 text-primary" fill="currentColor" />
                    <span className="min-w-0 flex-1 truncate text-[14px] text-foreground">{entry.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <Button
          type="button"
          onClick={() => onSelect(resolvedPath)}
          disabled={!resolvedPath || loading || Boolean(error) || directoryInput.trim() !== current}
          className="tap mt-3 h-auto min-h-12 w-full gap-2 text-[15px]"
        >
          <Check className="size-4" />
          选择此文件夹
        </Button>
      </div>
    </Sheet>
  )
}
