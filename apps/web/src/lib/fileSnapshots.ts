import type { FileContent, FileEntry } from '@aiveos/protocol'
import { ApiError, getRunnerApi } from './api'
import { filePathKey, matchesFilePath } from './fileLink'
import { runnerId as routeRunnerId } from './runner'
import { useRunnerId } from './runnerScope'
import { registerLogoutCleanup } from './runtime'
import { parentPath } from './workspace'

const MAX_FILES = 12
const FRESH_MS = 2_000
const MAX_DIRECTORIES = 12
const DIRECTORY_FRESH_MS = 5_000

function createFileSnapshots(runnerId: string) {
  const api = getRunnerApi(runnerId)
  const snapshots = new Map<string, { content: FileContent; fetchedAt: number }>()
  const pending = new Map<string, Promise<FileContent>>()
  const directories = new Map<string, { entries: FileEntry[]; fetchedAt: number }>()
  const pendingDirectories = new Map<string, Promise<FileEntry[]>>()

  const fileDrafts = new Map<string, { text: string; base: FileContent }>()
  const savingFiles = new Set<string>()

  function isFileSaving(path: string): boolean {
    const key = filePathKey(path)
    return [...savingFiles].some((candidate) => filePathKey(candidate) === key)
  }

  function hasFileEdits(path: string, includeDescendants = false): boolean {
    return [...fileDrafts.keys(), ...savingFiles].some((candidate) =>
      matchesFilePath(candidate, path, includeDescendants),
    )
  }

  function getFileSnapshot(path: string): FileContent | null {
    return snapshots.get(path)?.content ?? null
  }

  function rememberFileSnapshot(path: string, content: FileContent) {
    pending.delete(path)
    snapshots.delete(path)
    snapshots.set(path, { content, fetchedAt: Date.now() })
    if (snapshots.size > MAX_FILES) {
      const oldest = snapshots.keys().next().value
      if (oldest !== undefined) snapshots.delete(oldest)
    }
  }

  function clearFileSnapshots() {
    snapshots.clear()
    pending.clear()
    directories.clear()
    pendingDirectories.clear()
    fileDrafts.clear()
    savingFiles.clear()
  }

  function invalidateFileSnapshot(path: string, includeDescendants = false) {
    for (const candidate of new Set([...snapshots.keys(), ...pending.keys()])) {
      if (matchesFilePath(candidate, path, includeDescendants)) {
        snapshots.delete(candidate)
        pending.delete(candidate)
      }
    }
  }

  function directoryKey(path: string, showHidden: boolean): string {
    return JSON.stringify([path, showHidden])
  }

  function getDirectorySnapshot(path: string, showHidden = false): FileEntry[] | null {
    return directories.get(directoryKey(path, showHidden))?.entries ?? null
  }

  function invalidateDirectorySnapshot(path: string, includeDescendants = false) {
    for (const key of new Set([...directories.keys(), ...pendingDirectories.keys()])) {
      const [candidate] = JSON.parse(key) as [string, boolean]
      if (matchesFilePath(candidate, path, includeDescendants)) {
        directories.delete(key)
        pendingDirectories.delete(key)
      }
    }
  }

  function invalidateEntrySnapshots(entry: FileEntry, replacement?: FileEntry) {
    const isDirectory = entry.type === 'directory'
    const paths = replacement ? [entry.path, replacement.path] : [entry.path]
    for (const path of paths) {
      invalidateFileSnapshot(path, isDirectory)
      if (isDirectory) invalidateDirectorySnapshot(path, true)
    }
    for (const parent of new Set(paths.map(parentPath))) invalidateDirectorySnapshot(parent)
  }

  function readDirectorySnapshot(path: string, force = false, showHidden = false): Promise<FileEntry[]> {
    const key = directoryKey(path, showHidden)
    const inFlight = pendingDirectories.get(key)
    if (inFlight) return inFlight

    const cached = directories.get(key)
    if (cached) {
      directories.delete(key)
      directories.set(key, cached)
      if (!force && Date.now() - cached.fetchedAt < DIRECTORY_FRESH_MS) return Promise.resolve(cached.entries)
    }

    const request = api.files(path, showHidden).then(
      ({ data }) => {
        if (pendingDirectories.get(key) !== request) return getDirectorySnapshot(path, showHidden) ?? data
        pendingDirectories.delete(key)
        const previous = directories.get(key)?.entries
        // Retain row identities so background refresh doesn't redraw identical entries.
        const byPath = new Map(previous?.map((entry) => [entry.path, entry]))
        const next = data.map((entry) => {
          const old = byPath.get(entry.path)
          return old?.name === entry.name && old.type === entry.type && old.size === entry.size ? old : entry
        })
        const entries =
          previous?.length === next.length && previous.every((entry, index) => entry === next[index]) ? previous : next
        directories.delete(key)
        directories.set(key, { entries, fetchedAt: Date.now() })
        if (directories.size > MAX_DIRECTORIES) {
          const oldest = directories.keys().next().value
          if (oldest !== undefined) directories.delete(oldest)
        }
        return entries
      },
      (error: unknown) => {
        if (pendingDirectories.get(key) === request) {
          pendingDirectories.delete(key)
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) directories.delete(key)
        }
        throw error
      },
    )
    pendingDirectories.set(key, request)
    return request
  }

  function readFileSnapshot(path: string, force = false): Promise<FileContent> {
    const inFlight = pending.get(path)
    if (inFlight) return inFlight

    const cached = snapshots.get(path)
    if (!force && cached && Date.now() - cached.fetchedAt < FRESH_MS) {
      snapshots.delete(path)
      snapshots.set(path, cached)
      return Promise.resolve(cached.content)
    }

    const request = api.fileContent(path).then(
      (response) => {
        if (pending.get(path) !== request) return getFileSnapshot(path) ?? response
        // Preserve object identity when revalidation returns identical content.
        const previous = snapshots.get(path)?.content
        const unchanged =
          previous &&
          previous.rev === response.rev &&
          previous.text === response.text &&
          previous.bytes === response.bytes &&
          previous.truncated === response.truncated &&
          previous.path === response.path
        const content = unchanged ? previous : response
        rememberFileSnapshot(path, content)
        return content
      },
      (error: unknown) => {
        if (pending.get(path) === request) {
          pending.delete(path)
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) snapshots.delete(path)
        }
        throw error
      },
    )
    pending.set(path, request)
    return request
  }

  return {
    hasFileEdits,
    isFileSaving,
    fileDrafts,
    getFileSnapshot,
    rememberFileSnapshot,
    clearFileSnapshots,
    invalidateFileSnapshot,
    invalidateEntrySnapshots,
    getDirectorySnapshot,
    invalidateDirectorySnapshot,
    readDirectorySnapshot,
    readFileSnapshot,
    savingFiles,
  }
}

const snapshotsByRunner = new Map<string, ReturnType<typeof createFileSnapshots>>()

export function getRunnerFileSnapshots(runnerId: string) {
  let snapshots = snapshotsByRunner.get(runnerId)
  if (!snapshots) {
    snapshots = createFileSnapshots(runnerId)
    snapshotsByRunner.set(runnerId, snapshots)
  }
  return snapshots
}

export function useRunnerFileSnapshots() {
  return getRunnerFileSnapshots(useRunnerId())
}

export function clearFileSnapshots() {
  for (const snapshots of snapshotsByRunner.values()) snapshots.clearFileSnapshots()
}

registerLogoutCleanup(clearFileSnapshots)

export const {
  getFileSnapshot,
  rememberFileSnapshot,
  getDirectorySnapshot,
  invalidateDirectorySnapshot,
  readDirectorySnapshot,
  readFileSnapshot,
} = getRunnerFileSnapshots(routeRunnerId)
