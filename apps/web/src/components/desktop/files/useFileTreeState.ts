import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileEntry } from '@aiveos/protocol'
import { useRunnerApi } from '../../../lib/api'
import { filePathKey as pathKey, matchesFilePath } from '../../../lib/fileLink'
import { useRunnerFileSnapshots } from '../../../lib/fileSnapshots'
import { onFileUploaded } from '../../../lib/fileUploads'
import { gitChanged } from '../../../lib/gitReview'
import { useRunnerId } from '../../../lib/runnerScope'
import { useWorkbenchStoreApi } from '../../../lib/workbench'
import { canMoveTo, type Directory, moveErrorText, rowsInDirectory, sortEntries, type TreeRow } from './fileTreeUtils'

export function useFileTreeState({
  rootPath,
  activeFilePath,
  visible,
  revealTarget,
  onOpenFile,
}: {
  rootPath: string
  activeFilePath: string | null
  visible: boolean
  revealTarget?: { path: string; seq: number }
  onOpenFile: (path: string, name: string, line?: number) => void
}) {
  const api = useRunnerApi()
  const runnerId = useRunnerId()
  const workbench = useWorkbenchStoreApi()
  const cache = useRunnerFileSnapshots()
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

  const registerRowElement = useCallback((path: string, element: HTMLDivElement | null) => {
    if (element) rowElements.current.set(path, element)
    else rowElements.current.delete(path)
  }, [])

  return {
    directories,
    expanded,
    rows,
    selectedPath,
    tabbablePath,
    showHidden,
    focusedPath,
    setFocusedPath,
    creation,
    dropTarget,
    setDropTarget,
    moveSource,
    setMoveSource,
    movingEntry,
    moveError,
    draggedRow,
    newFileButton,
    rowElements,
    loadDirectory,
    setDirectoryOpen,
    refreshTree,
    toggleHidden,
    handleEntryChanged,
    moveEntry,
    startCreation,
    closeCreation,
    handleCreated,
    registerRowElement,
  }
}
