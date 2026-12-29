import type { FileContent, FileEntry } from '@aiveos/protocol'
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from 'react'
import { useRunnerApi } from '../../lib/api'
import { fileReadError } from '../../lib/fileErrors'
import { matchesFilePath } from '../../lib/fileLink'
import { useRunnerFileSnapshots } from '../../lib/fileSnapshots'
import { onFileUploaded } from '../../lib/fileUploads'
import { useGitRefresh } from '../../lib/gitReview'
import { parentPath } from '../../lib/workspace'
import { EMPTY_ENTRIES, type FilesView, viewKey } from './viewState'

export interface UseFilesDataOptions {
  runnerId: string
  view: FilesView
  browsingRoot: string
  defaultCwd: string
  visible: boolean
  editing: boolean
  nativeMedia: boolean
  showHidden: boolean
  reload: number
  refresh: () => void
  setEntries: Dispatch<SetStateAction<FileEntry[]>>
  setContent: Dispatch<SetStateAction<FileContent | null>>
  setLoading: Dispatch<SetStateAction<boolean>>
  setError: Dispatch<SetStateAction<string | null>>
}

export function useFilesData({
  runnerId,
  view,
  browsingRoot,
  defaultCwd,
  visible,
  editing,
  nativeMedia,
  showHidden,
  reload,
  refresh,
  setEntries,
  setContent,
  setLoading,
  setError,
}: UseFilesDataOptions) {
  const api = useRunnerApi()
  const cache = useRunnerFileSnapshots()
  const [diff, setDiff] = useState('')
  const loadedDiff = useRef('')
  const [diffRoot, setDiffRoot] = useState<string>()
  const lastReload = useRef(reload)

  useGitRefresh(visible && view.kind === 'diff' ? view.git?.repo || browsingRoot : undefined, refresh)

  useEffect(() => {
    if (!visible || view.kind !== 'list') return
    let timer: number | undefined
    const unsubscribe = onFileUploaded((job) => {
      if (job.runnerId !== runnerId || !job.entry || !matchesFilePath(job.entry.path, view.path, true)) return
      timer ??= window.setTimeout(() => {
        timer = undefined
        refresh()
      }, 180)
    })
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
    }
  }, [refresh, runnerId, view, visible])

  useEffect(() => {
    if (!visible || editing) return
    if (view.kind === 'list' && !view.path) return
    if (view.kind === 'diff' && !view.path && !defaultCwd) return
    if (nativeMedia) {
      lastReload.current = reload
      setLoading(false)
      setError(null)
      return
    }

    let cancelled = false
    const force = reload !== lastReload.current
    lastReload.current = reload
    const cached = view.kind === 'file' ? cache.getFileSnapshot(view.path) : null
    const cachedEntries = view.kind === 'list' ? cache.getDirectorySnapshot(view.path, showHidden) : null
    if (cached) setContent(cached)
    if (view.kind === 'list') setEntries(cachedEntries ?? EMPTY_ENTRIES)
    setLoading(view.kind === 'diff' ? loadedDiff.current !== viewKey(view) : !cached && !cachedEntries)
    setError(null)

    void (async () => {
      try {
        if (view.kind === 'list') {
          const res = await cache.readDirectorySnapshot(view.path, force, showHidden)
          if (!cancelled) setEntries(res)
        } else if (view.kind === 'file') {
          const res = await cache.readFileSnapshot(view.path, force)
          if (!cancelled) setContent(res)
        } else {
          const res = await (view.git
            ? view.git.commit
              ? api.gitCommitDiff(view.git.repo, view.git.commit, view.git.relative)
              : api.gitDiff(view.git.repo, view.path, view.git.range ? view.git.range === 'staged' : undefined)
            : view.path
              ? api.fileDiff(view.directory ? view.path : parentPath(view.path), view.path)
              : api.fileDiff(defaultCwd))
          if (!cancelled) {
            loadedDiff.current = viewKey(view)
            setDiffRoot(res.repoRoot)
            setDiff(res.diff)
          }
        }
      } catch (err) {
        if (cancelled) return
        if (view.kind === 'diff') {
          loadedDiff.current = ''
          setDiff('')
        }
        setError(fileReadError(err))
        if (view.kind === 'file' && !cache.getFileSnapshot(view.path)) setContent(null)
        if (view.kind === 'list' && !cache.getDirectorySnapshot(view.path, showHidden)) setEntries(EMPTY_ENTRIES)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [
    view,
    defaultCwd,
    reload,
    visible,
    nativeMedia,
    editing,
    api,
    cache,
    showHidden,
    setContent,
    setEntries,
    setError,
    setLoading,
  ])

  return { diff, diffRoot }
}
