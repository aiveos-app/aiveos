import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import {
  ChevronRight,
  Columns2,
  Ellipsis,
  FileCode2,
  FileImage,
  FilePlus2,
  FileVideo,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  RefreshCw,
  Search,
  Upload,
} from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import { isImageFile, isVideoFile } from '../../lib/fileImage'
import type { FileEntry, Project } from '@aiveos/protocol'
import { ApiError, useRunnerApi } from '../../lib/api'
import { filePathKey as pathKey, matchesFilePath } from '../../lib/fileLink'
import { useRunnerFileSnapshots } from '../../lib/fileSnapshots'
import { gitChanged } from '../../lib/gitReview'
import { useRunnerId } from '../../lib/runnerScope'
import FileActions from '../FileActions'
import FileCreateForm from '../FileCreateForm'
import { useFileUploadPicker } from '../FileUploadPicker'
import { onFileUploaded } from '../../lib/fileUploads'
import { useWorkspaceStore } from '../../lib/workspace'
import { useWorkbenchStoreApi } from '../../lib/workbench'
import DirectoryPickerSheet from '../DirectoryPickerSheet'
import WorkspaceSearchPanel from '../WorkspaceSearchPanel'
import WorkbenchContextMenu, { MENU_ITEM } from './WorkbenchContextMenu'
import { FileTreeSkeleton } from '../LoadingStates'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { Hint } from '../ui/tooltip'

interface SidebarProps {
  activeFilePath: string | null
  visible?: boolean
  revealTarget?: { path: string; seq: number }
  canSplit: boolean
  runnerName?: string
  onOpenFile: (path: string, name: string, line?: number) => void
  onSplitFile: (path: string, name: string) => void
  onOpenDiff: (path: string, directory: boolean) => void
}

interface Directory {
  entries?: FileEntry[]
  loading?: boolean
  error?: string
}

interface TreeRow {
  entry: FileEntry
  parent: string
  level: number
  position: number
  siblings: number
}

const toolbarButton =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline focus-visible:outline-primary disabled:opacity-40'
const workspaceEntryDragType = 'application/x-aiveos-workspace-entry'

function canMoveTo({ entry, parent }: TreeRow, directory: string) {
  return (
    !matchesFilePath(directory, parent) && !(entry.type === 'directory' && matchesFilePath(directory, entry.path, true))
  )
}

function moveErrorText(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 409) return '目标文件夹已有同名文件或文件夹。'
    if (error.status === 404) return '找不到要移动的文件或目标文件夹，请刷新后重试。'
    if (error.code === 'file_move_into_self') return '无法将文件夹移动到它自身或其子目录。'
    if (error.code === 'file_move_cross_volume') return '暂不支持跨磁盘移动。'
    if (error.status === 400 && error.code === 'path and name are required') return '请更新 Runner 后再移动文件。'
  }
  return error instanceof Error ? `移动失败。${error.message}` : '移动失败，请重试。'
}

function sortEntries(entries: FileEntry[]) {
  return entries.sort(
    (a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name, 'zh-CN'),
  )
}

function rowsInDirectory(
  directories: Record<string, Directory>,
  expanded: ReadonlySet<string>,
  parent: string,
  level = 1,
): TreeRow[] {
  const entries = directories[parent]?.entries ?? []
  return entries.flatMap((entry, index) => {
    const row = { entry, parent, level, position: index + 1, siblings: entries.length }
    return entry.type === 'directory' && expanded.has(entry.path)
      ? [row, ...rowsInDirectory(directories, expanded, entry.path, level + 1)]
      : [row]
  })
}

function DirectoryFeedback({
  directory,
  onRetry,
  root = false,
}: {
  directory: Directory | undefined
  onRetry: () => void
  root?: boolean
}) {
  if (directory?.error) {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-destructive" title={directory.error}>
        <span className="truncate" role="status">
          无法读取{root ? '工作区' : '目录'}
        </span>
        <button type="button" className="shrink-0 rounded px-1 underline focus-visible:outline" onClick={onRetry}>
          重试
        </button>
      </div>
    )
  }
  if (!directory?.entries) return <FileTreeSkeleton root={root} />
  if (directory.entries.length === 0) return <span>{root ? '工作区为空' : '空目录'}</span>
  return null
}

function WorkspaceFileTree({
  rootPath,
  projects,
  activeFilePath,
  visible = true,
  revealTarget,
  canSplit,
  runnerName,
  onOpenFile,
  onSplitFile,
  onOpenDiff,
  onChooseDirectory,
}: SidebarProps & { rootPath: string; projects: Project[]; onChooseDirectory: () => void }) {
  const api = useRunnerApi()
  const runnerId = useRunnerId()
  const workbench = useWorkbenchStoreApi()
  const cache = useRunnerFileSnapshots()
  const upload = useFileUploadPicker(runnerName)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [moveSource, setMoveSource] = useState<TreeRow | null>(null)
  const [movingEntry, setMovingEntry] = useState<FileEntry | null>(null)
  const [moveError, setMoveError] = useState('')
  const draggedRow = useRef<TreeRow | null>(null)
  const [directories, setDirectories] = useState<Record<string, Directory>>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [showHidden, setShowHidden] = useState(false)
  const showHiddenRef = useRef(showHidden)
  const [focusedPath, setFocusedPath] = useState<string | null>(null)
  const [creation, setCreation] = useState<{ directory: string; type: FileEntry['type'] } | null>(null)
  const createAfterMenu = useRef<FileEntry['type'] | null>(null)
  const newFileButton = useRef<HTMLButtonElement>(null)
  const pending = useRef(new Map<string, object>())
  const rowElements = useRef(new Map<string, HTMLDivElement>())
  const reveal = useRef<{ path: string | null; nonce: number; completed: boolean }>({
    path: null,
    nonce: 0,
    completed: false,
  })
  const revealAnimation = useRef<Animation | null>(null)
  const lastRevealedSeq = useRef<number>(0)
  const [pendingReveal, setPendingReveal] = useState<{ path: string; seq: number }>()

  const loadDirectory = useCallback(
    async (path: string) => {
      if (pending.current.has(path)) return
      const request = {}
      pending.current.set(path, request)
      setDirectories((previous) => ({
        ...previous,
        [path]: { entries: previous[path]?.entries, loading: true },
      }))
      try {
        const { data } = await api.files(path, showHiddenRef.current)
        if (pending.current.get(path) !== request) return
        const entries = sortEntries(data)
        setDirectories((previous) => ({ ...previous, [path]: { entries } }))
      } catch (error) {
        if (pending.current.get(path) !== request) return
        setDirectories((previous) => ({
          ...previous,
          [path]: { entries: previous[path]?.entries, error: (error as Error).message },
        }))
      } finally {
        if (pending.current.get(path) === request) pending.current.delete(path)
      }
    },
    [api],
  )

  useEffect(() => {
    if (visible) void loadDirectory(rootPath)
    else {
      setCreation(null)
      setMoveSource(null)
    }
  }, [rootPath, loadDirectory, visible])

  useEffect(() => {
    if (!visible) return
    const touched = new Set<string>()
    let timer: number | undefined
    const unsubscribe = onFileUploaded((job) => {
      if (job.runnerId !== runnerId || !job.entry) return
      const path = job.entry.path
      for (const directory of [rootPath, ...expanded]) {
        if (matchesFilePath(path, directory, true)) touched.add(directory)
      }
      if (!touched.size || timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        for (const directory of touched) {
          pending.current.delete(directory)
          void loadDirectory(directory)
        }
        touched.clear()
      }, 180)
    })
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
    }
  }, [expanded, loadDirectory, rootPath, runnerId, visible])

  useEffect(() => {
    if (!revealTarget || revealTarget.seq === lastRevealedSeq.current) return
    const rootKey = pathKey(rootPath)
    const rootPrefix = rootKey.endsWith('/') ? rootKey : `${rootKey}/`
    const target = pathKey(revealTarget.path)
    const relative = target.startsWith(rootPrefix) ? target.slice(rootPrefix.length) : ''
    const hasHiddenSegment = relative.split('/').some((seg) => seg.startsWith('.') && seg.length > 1)
    if (hasHiddenSegment && !showHiddenRef.current) {
      showHiddenRef.current = true
      pending.current.clear()
      setDirectories({})
      setShowHidden(true)
      void loadDirectory(rootPath)
    }
    setPendingReveal(revealTarget)
  }, [loadDirectory, revealTarget, rootPath])

  const activeKey = activeFilePath ? pathKey(activeFilePath) : null
  const revealKey = pendingReveal ? pathKey(pendingReveal.path) : activeKey
  const revealNonce = pendingReveal?.seq ?? 0
  useEffect(() => {
    if (reveal.current.path !== revealKey || (revealNonce > 0 && reveal.current.nonce !== revealNonce)) {
      reveal.current = { path: revealKey, nonce: revealNonce, completed: false }
    }
    if (!visible || !revealKey || reveal.current.completed) return

    // Walk the runner's directory entries so requests use the displayed paths
    // even if the file link uses a different slash style or drive-letter case.
    let parent = rootPath
    const ancestors: string[] = []
    while (true) {
      const entry = directories[parent]?.entries?.find((item) => {
        const key = pathKey(item.path)
        return key === revealKey || (item.type === 'directory' && revealKey.startsWith(`${key}/`))
      })
      if (!entry) break
      if (entry.type === 'file' || pathKey(entry.path) === revealKey) {
        reveal.current.completed = true
        break
      }
      ancestors.push(entry.path)
      parent = entry.path
      if (!directories[parent]) {
        void loadDirectory(parent)
        break
      }
    }
    if (ancestors.length) {
      setExpanded((previous) =>
        ancestors.every((path) => previous.has(path)) ? previous : new Set([...previous, ...ancestors]),
      )
    }
  }, [revealKey, revealNonce, visible, rootPath, directories, loadDirectory])

  const rows = useMemo(() => rowsInDirectory(directories, expanded, rootPath), [directories, expanded, rootPath])
  const selectedPath = activeKey
    ? rows.find(({ entry }) => entry.type === 'file' && pathKey(entry.path) === activeKey)?.entry.path
    : undefined
  const tabbablePath = rows.some(({ entry }) => entry.path === focusedPath)
    ? focusedPath
    : (selectedPath ?? rows[0]?.entry.path)

  useEffect(() => {
    if (visible && selectedPath && !pendingReveal) {
      rowElements.current.get(selectedPath)?.scrollIntoView({ block: 'nearest' })
    }
  }, [pendingReveal, selectedPath, visible])

  useEffect(() => {
    if (!visible || !pendingReveal) return
    const target = pathKey(pendingReveal.path)
    const matched = rows.find(({ entry }) => pathKey(entry.path) === target)?.entry.path
    if (!matched) return
    const row = rowElements.current.get(matched)
    if (!row) return
    lastRevealedSeq.current = pendingReveal.seq
    setFocusedPath(matched)
    row.scrollIntoView({ block: 'center' })
    revealAnimation.current?.cancel()
    const highlight = {
      backgroundColor: 'color-mix(in srgb, var(--workbench-focus) 24%, transparent)',
      boxShadow: 'inset 0 0 0 2px var(--workbench-focus)',
    }
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    revealAnimation.current = row.animate(
      reducedMotion
        ? [highlight, highlight]
        : [highlight, { ...highlight, offset: 0.35 }, { backgroundColor: 'transparent', boxShadow: 'none' }],
      { id: 'workbench-file-reveal', duration: 1800, easing: 'ease-out' },
    )
    setPendingReveal(undefined)
  }, [pendingReveal, rows, visible])

  useEffect(() => () => revealAnimation.current?.cancel(), [])

  function setDirectoryOpen(path: string, open: boolean) {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (open) next.add(path)
      else next.delete(path)
      return next
    })
    if (open) void loadDirectory(path)
    else {
      if (creation && matchesFilePath(creation.directory, path, true)) setCreation(null)
      if (activeKey?.startsWith(`${pathKey(path)}/`)) {
        reveal.current = { path: activeKey, nonce: reveal.current.nonce, completed: true }
      }
    }
  }

  function activateRow(entry: FileEntry, split = false) {
    setFocusedPath(entry.path)
    if (entry.type === 'directory') setDirectoryOpen(entry.path, !expanded.has(entry.path))
    else if (split) {
      if (canSplit) onSplitFile(entry.path, entry.name)
    } else onOpenFile(entry.path, entry.name)
  }

  function handleRowKey(event: KeyboardEvent<HTMLDivElement>, row: TreeRow, index: number) {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return
    const { entry, parent } = row
    let target: string | undefined
    switch (event.key) {
      case 'ArrowUp':
        target = rows[index - 1]?.entry.path
        break
      case 'ArrowDown':
        target = rows[index + 1]?.entry.path
        break
      case 'Home':
        target = rows[0]?.entry.path
        break
      case 'End':
        target = rows.at(-1)?.entry.path
        break
      case 'ArrowRight':
        if (entry.type === 'directory') {
          if (!expanded.has(entry.path)) setDirectoryOpen(entry.path, true)
          else if (rows[index + 1]?.parent === entry.path) target = rows[index + 1].entry.path
        }
        break
      case 'ArrowLeft':
        if (expanded.has(entry.path)) setDirectoryOpen(entry.path, false)
        else target = parent
        break
      case 'Enter':
      case ' ':
        activateRow(entry, event.key === 'Enter' && event.shiftKey)
        break
      default:
        return
    }
    event.preventDefault()
    if (target) rowElements.current.get(target)?.focus()
  }

  function refreshTree() {
    void loadDirectory(rootPath)
    for (const { entry } of rows) {
      if (expanded.has(entry.path)) void loadDirectory(entry.path)
    }
  }

  function toggleHidden() {
    const next = !showHidden
    showHiddenRef.current = next
    pending.current.clear()
    setDirectories({})
    setCreation(null)
    setShowHidden(next)
    reveal.current.completed = false
    void loadDirectory(rootPath)
    for (const path of expanded) void loadDirectory(path)
  }

  function handleEntryChanged(row: TreeRow, replacement?: FileEntry, destination?: string) {
    if (row.entry.type === 'directory') {
      const path = row.entry.path
      const affected = (candidate: string) =>
        matchesFilePath(candidate, path, true) || (replacement && matchesFilePath(candidate, replacement.path, true))
      if (creation && affected(creation.directory)) setCreation(null)
      for (const candidate of pending.current.keys()) {
        if (affected(candidate)) pending.current.delete(candidate)
      }
      setDirectories((previous) =>
        Object.fromEntries(Object.entries(previous).filter(([candidate]) => !affected(candidate))),
      )
      setExpanded((previous) => {
        const next = new Set([...previous].filter((candidate) => !affected(candidate)))
        if (replacement && previous.has(path)) next.add(replacement.path)
        return next
      })
      if (replacement && expanded.has(path)) void loadDirectory(replacement.path)
    }
    pending.current.delete(row.parent)
    void loadDirectory(row.parent)
    if (destination) {
      pending.current.delete(destination)
      void loadDirectory(destination)
    }
  }

  async function moveEntry(row: TreeRow, directory: string) {
    if (movingEntry || !canMoveTo(row, directory)) return
    const { entry } = row
    const isDirectory = entry.type === 'directory'
    if (cache.hasFileEdits(entry.path, isDirectory)) {
      setMoveError('请先完成文件编辑或等待保存完成，再移动。')
      return
    }
    setMovingEntry(entry)
    setMoveError('')
    try {
      const replacement = await api.moveFile(entry.path, directory, entry.type)
      setDirectories((previous) => {
        const source = previous[row.parent]
        if (!source?.entries) return previous
        const entries = source.entries.filter((item) => item.path !== entry.path)
        return { ...previous, [row.parent]: { ...source, entries } }
      })
      cache.invalidateEntrySnapshots(entry, replacement)
      workbench.getState().fileChanged(entry.path, replacement, runnerId, isDirectory)
      const target =
        [rootPath, ...Object.keys(directories)].find((path) => matchesFilePath(path, directory)) ?? directory
      const destination = matchesFilePath(target, rootPath, true) ? target : undefined
      if (destination && destination !== rootPath) {
        setExpanded((previous) => (previous.has(destination) ? previous : new Set([...previous, destination])))
      }
      handleEntryChanged(row, replacement, destination)
      gitChanged(runnerId, row.parent)
      gitChanged(runnerId, target)
    } catch (error) {
      setMoveError(moveErrorText(error))
    } finally {
      setMovingEntry(null)
    }
  }

  function dropDirectory(target: EventTarget) {
    return (
      (target instanceof Element
        ? target.closest<HTMLElement>('[data-drop-directory]')?.dataset.dropDirectory
        : null) ?? rootPath
    )
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    const internal = event.dataTransfer.types.includes(workspaceEntryDragType)
    if (!internal && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    const directory = dropDirectory(event.target)
    const row = draggedRow.current
    if (internal && (!row || movingEntry || !canMoveTo(row, directory))) {
      event.dataTransfer.dropEffect = 'none'
      setDropTarget(null)
      return
    }
    event.dataTransfer.dropEffect = internal ? 'move' : 'copy'
    setDropTarget(directory)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    const internal = event.dataTransfer.types.includes(workspaceEntryDragType)
    if (!internal && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    setDropTarget(null)
    const directory = dropDirectory(event.target)
    if (internal) {
      const row = draggedRow.current
      draggedRow.current = null
      if (row) void moveEntry(row, directory)
    } else {
      if (directory !== rootPath) setDirectoryOpen(directory, true)
      void upload.drop(directory, event.dataTransfer)
    }
  }

  function startCreation(directory: string, type: FileEntry['type']) {
    if (creation) return
    if (directory !== rootPath) setDirectoryOpen(directory, true)
    setCreation({ directory, type })
  }

  function closeCreation() {
    if (!creation) return
    setCreation(null)
    requestAnimationFrame(() => {
      const target = rowElements.current.get(creation.directory) ?? newFileButton.current
      target?.focus({ preventScroll: true })
    })
  }

  function handleCreated(directory: string, entry: FileEntry) {
    if (entry.type === 'file') setCreation(null)
    else closeCreation()
    if (showHidden || !entry.name.startsWith('.')) {
      setDirectories((previous) => {
        const entries = previous[directory]?.entries
        if (!entries) return previous
        return {
          ...previous,
          [directory]: { entries: sortEntries([...entries.filter((item) => item.path !== entry.path), entry]) },
        }
      })
    }
    pending.current.delete(directory)
    void loadDirectory(directory)
    if (entry.type === 'file') onOpenFile(entry.path, entry.name)
  }

  function creationRow(directory: string, level: number) {
    if (creation?.directory !== directory) return null
    return (
      <div role="none" className="py-0.5" style={{ paddingLeft: `min(${level * 12 + 28}px, 40%)` }}>
        <FileCreateForm
          inline
          directory={directory}
          type={creation.type}
          onCreated={(entry) => handleCreated(directory, entry)}
          onCancel={closeCreation}
        />
      </div>
    )
  }

  const root = directories[rootPath]
  const focusedRow = rows.find(({ entry }) => entry.path === focusedPath)
  const diffDirectory =
    focusedRow?.entry.type === 'directory' ? focusedRow.entry.path : (focusedRow?.parent ?? rootPath)
  const workspaceName =
    rootPath
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .at(-1) || rootPath
  return (
    <div className="flex h-full flex-col overflow-hidden">
      {upload.inputs}
      {moveSource && (
        <DirectoryPickerSheet
          projects={projects}
          initialPath={rootPath}
          title={`移动 ${moveSource.entry.name}`}
          selectLabel="移到此文件夹"
          canSelect={(path) => canMoveTo(moveSource, path)}
          onClose={() => setMoveSource(null)}
          onSelect={(path) => {
            setMoveSource(null)
            void moveEntry(moveSource, path)
          }}
        />
      )}
      <div className="flex h-9 shrink-0 items-center gap-1.5 px-2.5">
        <span title={rootPath} className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
          {workspaceName}
        </span>
        <button
          ref={newFileButton}
          type="button"
          onClick={() => startCreation(diffDirectory, 'file')}
          title={`新建文件 · ${diffDirectory}`}
          aria-label="新建文件"
          disabled={creation !== null}
          className={toolbarButton}
        >
          <FilePlus2 className="size-3.5" strokeWidth={1.6} />
        </button>
        <button
          type="button"
          onClick={() => startCreation(diffDirectory, 'directory')}
          title={`新建文件夹 · ${diffDirectory}`}
          aria-label="新建文件夹"
          disabled={creation !== null}
          className={toolbarButton}
        >
          <FolderPlus className="size-3.5" strokeWidth={1.6} />
        </button>
        <button
          type="button"
          onClick={refreshTree}
          title="刷新文件树"
          aria-label="刷新文件树"
          className={toolbarButton}
        >
          <RefreshCw className={`size-3.5 ${root?.loading ? 'motion-safe:animate-spin' : ''}`} strokeWidth={1.5} />
        </button>
        <DropdownMenu modal={false}>
          <Hint content="更多操作" side="bottom">
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="资源管理器更多操作" className={toolbarButton}>
                <Ellipsis aria-hidden="true" className="size-4" />
              </button>
            </DropdownMenuTrigger>
          </Hint>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onChooseDirectory}>
              <FolderOpen aria-hidden="true" />
              选择浏览目录
            </DropdownMenuItem>
            <DropdownMenuCheckboxItem
              checked={showHidden}
              onCheckedChange={toggleHidden}
              onSelect={(event) => event.preventDefault()}
            >
              显示隐藏文件和目录
            </DropdownMenuCheckboxItem>
            <DropdownMenuItem onSelect={() => onOpenDiff(diffDirectory, true)} title={diffDirectory}>
              <GitBranch aria-hidden="true" />
              查看当前目录改动
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger title={`上传 · ${diffDirectory}`}>
                <Upload aria-hidden="true" />
                上传
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent>
                  <DropdownMenuItem onSelect={() => upload.pick(diffDirectory)}>上传文件</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => upload.pick(diffDirectory, true)}>上传文件夹</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {upload.reading && (
        <p role="status" className="px-2 text-xs text-muted-foreground">
          正在读取拖入的文件…
        </p>
      )}
      {upload.error && (
        <p role="alert" className="px-2 text-xs text-destructive">
          {upload.error}
        </p>
      )}
      {movingEntry && (
        <p role="status" className="truncate px-2 text-xs text-muted-foreground">
          正在移动 {movingEntry.name}…
        </p>
      )}
      {moveError && (
        <p role="alert" className="break-words px-2 text-xs text-destructive">
          {moveError}
        </p>
      )}
      <div
        className={`scroll-y flex min-h-0 flex-1 flex-col px-1.5 pb-3 ${dropTarget === rootPath ? 'bg-primary/10 outline-1 -outline-offset-1 outline-primary' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
            setDropTarget(null)
        }}
        onDrop={handleDrop}
      >
        {((!root?.entries?.length && creation?.directory !== rootPath) || root?.error) && (
          <div className="px-2 py-1 text-xs text-muted-foreground">
            <DirectoryFeedback root directory={root} onRetry={() => void loadDirectory(rootPath)} />
          </div>
        )}
        <div role="tree" aria-label="工作区文件">
          {creationRow(rootPath, 0)}
          {rows.map((row, index) => {
            const { entry, level, position, siblings } = row
            const directory = directories[entry.path]
            const isDirectory = entry.type === 'directory'
            const isOpen = isDirectory && expanded.has(entry.path)
            const isSelected = entry.path === selectedPath
            const Icon = isDirectory
              ? isOpen
                ? FolderOpen
                : Folder
              : isVideoFile(entry.path)
                ? FileVideo
                : isImageFile(entry.path)
                  ? FileImage
                  : FileCode2
            const indent = `min(${(level - 1) * 12 + 8}px, 40%)`

            const rowElement = (
              <div
                ref={(element) => {
                  if (element) rowElements.current.set(entry.path, element)
                  else rowElements.current.delete(entry.path)
                }}
                role="treeitem"
                data-drop-directory={isDirectory ? entry.path : row.parent}
                draggable={movingEntry === null}
                aria-label={entry.name}
                aria-level={level}
                aria-posinset={position}
                aria-setsize={siblings}
                aria-expanded={isDirectory ? isOpen : undefined}
                aria-selected={isSelected}
                aria-keyshortcuts={isDirectory ? undefined : 'Shift+Enter'}
                tabIndex={tabbablePath === entry.path ? 0 : -1}
                style={{ paddingLeft: indent }}
                onFocus={() => setFocusedPath(entry.path)}
                onClick={() => activateRow(entry)}
                onKeyDown={(event) => handleRowKey(event, row, index)}
                onDragStart={(event) => {
                  draggedRow.current = row
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData(workspaceEntryDragType, 'move')
                }}
                onDragEnd={() => {
                  draggedRow.current = null
                  setDropTarget(null)
                }}
                className={`group flex h-7 cursor-pointer select-none items-center gap-1.5 rounded-md pr-1.5 text-[12.5px] transition-colors focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-primary ${
                  isDirectory && dropTarget === entry.path
                    ? 'bg-primary/15 outline-1 -outline-offset-1 outline-primary'
                    : isSelected
                      ? 'bg-primary/12 font-medium text-foreground'
                      : 'text-foreground/85 hover:bg-secondary/60 hover:text-foreground'
                }`}
              >
                {isDirectory ? (
                  <ChevronRight
                    className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${isOpen ? 'rotate-90' : ''}`}
                    strokeWidth={1.6}
                  />
                ) : (
                  <span className="size-3.5 shrink-0" />
                )}
                <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                <span className="min-w-0 truncate" title={entry.name}>
                  {entry.name}
                </span>
                {isDirectory ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    title={`查看 ${entry.name} 改动`}
                    aria-label={`查看 ${entry.name} 改动`}
                    onClick={(event) => {
                      event.stopPropagation()
                      onOpenDiff(entry.path, entry.type === 'directory')
                    }}
                    className="ml-auto flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-raised hover:text-foreground focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
                  >
                    <GitBranch className="size-3" strokeWidth={1.6} />
                  </button>
                ) : (
                  <button
                    type="button"
                    tabIndex={-1}
                    title={canSplit ? '分屏打开 (Shift+Enter)' : '已达到四分屏上限'}
                    aria-label={`分屏打开 ${entry.name}`}
                    disabled={!canSplit}
                    onClick={(event) => {
                      event.stopPropagation()
                      onSplitFile(entry.path, entry.name)
                    }}
                    className="ml-auto flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-raised hover:text-foreground focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 disabled:opacity-30"
                  >
                    <Columns2 className="size-3" strokeWidth={1.6} />
                  </button>
                )}
              </div>
            )
            return (
              <div key={entry.path} role="none">
                <FileActions
                  entry={entry}
                  root={rootPath}
                  onChanged={(replacement) => handleEntryChanged(row, replacement)}
                  onCreate={!creation && isDirectory ? (type) => startCreation(entry.path, type) : undefined}
                  onUpload={isDirectory ? (folder) => upload.pick(entry.path, folder) : undefined}
                  onMove={movingEntry ? undefined : () => setMoveSource(row)}
                >
                  {rowElement}
                </FileActions>
                {isOpen && creationRow(entry.path, level)}
                {isOpen &&
                  ((!directory?.entries?.length && creation?.directory !== entry.path) || directory?.error) && (
                    <div
                      role="none"
                      style={{ paddingLeft: `min(${level * 12 + 26}px, 50%)` }}
                      className="py-1 text-[11px] text-muted-foreground"
                    >
                      <DirectoryFeedback directory={directory} onRetry={() => void loadDirectory(entry.path)} />
                    </div>
                  )}
              </div>
            )
          })}
        </div>
        <WorkbenchContextMenu
          label="工作区操作"
          container={null}
          trigger={<div className="min-h-4 flex-1" />}
          onCloseAutoFocus={(event) => {
            const type = createAfterMenu.current
            createAfterMenu.current = null
            if (type) {
              event.preventDefault()
              startCreation(rootPath, type)
            }
          }}
        >
          <ContextMenu.Item
            className={MENU_ITEM}
            disabled={creation !== null}
            onSelect={() => (createAfterMenu.current = 'file')}
          >
            <FilePlus2 className="size-3.5" />
            新建文件
          </ContextMenu.Item>
          <ContextMenu.Item
            className={MENU_ITEM}
            disabled={creation !== null}
            onSelect={() => (createAfterMenu.current = 'directory')}
          >
            <FolderPlus className="size-3.5" />
            新建文件夹
          </ContextMenu.Item>
          <ContextMenu.Item className={MENU_ITEM} onSelect={() => upload.pick(rootPath)}>
            <Upload className="size-3.5" />
            上传文件
          </ContextMenu.Item>
          <ContextMenu.Item className={MENU_ITEM} onSelect={() => upload.pick(rootPath, true)}>
            <Upload className="size-3.5" />
            上传文件夹
          </ContextMenu.Item>
        </WorkbenchContextMenu>
      </div>
    </div>
  )
}

export default function DesktopFileSidebar({
  rootPath,
  waitingForSession,
  onChangeRoot,
  ...props
}: SidebarProps & {
  rootPath: string
  waitingForSession: boolean
  onChangeRoot: (path: string) => void
}) {
  const runnerId = useRunnerId()
  const projects = useWorkspaceStore((state) => state.projects)
  const workspaceLoaded = useWorkspaceStore((state) => state.loaded)
  const workspaceError = useWorkspaceStore((state) => state.error)
  const loadWorkspace = useWorkspaceStore((state) => state.load)
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const [panelMode, setPanelMode] = useState<'files' | 'search'>('files')
  const revealSeq = props.revealTarget?.seq
  useEffect(() => {
    if (revealSeq) setPanelMode('files')
  }, [revealSeq])

  if (workspaceLoaded && rootPath) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1 text-[11px]">
          {(
            [
              { id: 'files', label: '文件', Icon: FolderOpen },
              { id: 'search', label: '搜索', Icon: Search },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={panelMode === id}
              onClick={() => setPanelMode(id)}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                panelMode === id
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
              }`}
            >
              <Icon className="size-3" strokeWidth={1.6} />
              {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1">
          {panelMode === 'files' ? (
            <WorkspaceFileTree
              key={JSON.stringify([runnerId, rootPath])}
              rootPath={rootPath}
              projects={projects}
              onChooseDirectory={() => setPickingDirectory(true)}
              {...props}
            />
          ) : (
            <WorkspaceSearchPanel
              key={JSON.stringify(['search', runnerId, rootPath])}
              root={rootPath}
              onOpenFile={(path, name, line) => props.onOpenFile(path, name, line)}
            />
          )}
        </div>
        {pickingDirectory && (
          <DirectoryPickerSheet
            key={runnerId}
            projects={projects}
            initialPath={rootPath}
            title="选择浏览目录"
            onClose={() => setPickingDirectory(false)}
            onSelect={(path) => {
              onChangeRoot(path)
              setPickingDirectory(false)
            }}
          />
        )}
      </div>
    )
  }

  return (
    <div className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground">
      <span role="status">
        {workspaceError
          ? '无法加载工作区'
          : waitingForSession
            ? '正在获取会话目录…'
            : workspaceLoaded
              ? '没有可用的工作区'
              : '正在加载工作区…'}
      </span>
      {workspaceError && (
        <button
          type="button"
          title={workspaceError}
          className="rounded px-1 text-destructive underline focus-visible:outline"
          onClick={() => void loadWorkspace()}
        >
          重试
        </button>
      )}
    </div>
  )
}
