import type { FileContent, FileEntry } from '@aiveos/protocol'
import { ApiError, getRunnerApi } from './api'
import { filePathKey } from './fileLink'
import { runnerId as routeRunnerId } from './runner'
import { useRunnerId } from './runnerScope'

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

  function hasFileEdits(path: string): boolean {
    const key = filePathKey(path)
    return isFileSaving(path) || [...fileDrafts.keys()].some((candidate) => filePathKey(candidate) === key)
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

  function invalidateFileSnapshot(path: string) {
    const key = filePathKey(path)
    for (const candidate of new Set([...snapshots.keys(), ...pending.keys()])) {
      if (filePathKey(candidate) === key) {
        snapshots.delete(candidate)
        pending.delete(candidate)
      }
    }
  }

  function getDirectorySnapshot(path: string): FileEntry[] | null {
    return directories.get(path)?.entries ?? null
  }

  function invalidateDirectorySnapshot(path: string) {
    directories.delete(path)
    pendingDirectories.delete(path)
  }

  function readDirectorySnapshot(path: string, force = false): Promise<FileEntry[]> {
    const inFlight = pendingDirectories.get(path)
    if (inFlight) return inFlight

    const cached = directories.get(path)
    if (cached) {
      directories.delete(path)
      directories.set(path, cached)
      if (!force && Date.now() - cached.fetchedAt < DIRECTORY_FRESH_MS) return Promise.resolve(cached.entries)
    }

    const request = api.files(path, true).then(
      ({ data }) => {
        if (pendingDirectories.get(path) !== request) return getDirectorySnapshot(path) ?? data
        pendingDirectories.delete(path)
        const previous = directories.get(path)?.entries
        // Retain row identities so background refresh doesn't redraw identical entries.
        const byPath = new Map(previous?.map((entry) => [entry.path, entry]))
        const next = data.map((entry) => {
          const old = byPath.get(entry.path)
          return old?.name === entry.name && old.type === entry.type && old.size === entry.size ? old : entry
        })
        const entries =
          previous?.length === next.length && previous.every((entry, index) => entry === next[index]) ? previous : next
        directories.delete(path)
        directories.set(path, { entries, fetchedAt: Date.now() })
        if (directories.size > MAX_DIRECTORIES) {
          const oldest = directories.keys().next().value
          if (oldest !== undefined) directories.delete(oldest)
        }
        return entries
      },
      (error: unknown) => {
        if (pendingDirectories.get(path) === request) {
          pendingDirectories.delete(path)
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) directories.delete(path)
        }
        throw error
      },
    )
    pendingDirectories.set(path, request)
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

export const {
  getFileSnapshot,
  rememberFileSnapshot,
  getDirectorySnapshot,
  invalidateDirectorySnapshot,
  readDirectorySnapshot,
  readFileSnapshot,
} = getRunnerFileSnapshots(routeRunnerId)
