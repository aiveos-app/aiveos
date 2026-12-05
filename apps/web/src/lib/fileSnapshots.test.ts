import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileContent, FileEntry } from '@aiveos/protocol'
import { api, ApiError, getRunnerApi } from './api'
import {
  clearFileSnapshots,
  getDirectorySnapshot,
  getFileSnapshot,
  getRunnerFileSnapshots,
  invalidateDirectorySnapshot,
  readDirectorySnapshot,
  readFileSnapshot,
  rememberFileSnapshot,
} from './fileSnapshots'

const path = '/example.ts'
const initial: FileContent = { path, text: 'initial', rev: '1', bytes: 7, truncated: false }
const saved: FileContent = { ...initial, text: 'saved', rev: '2', bytes: 5 }

function deferredRead() {
  let resolve!: (content: FileContent) => void
  const promise = new Promise<FileContent>((finish) => {
    resolve = finish
  })
  return { promise, resolve }
}

beforeEach(clearFileSnapshots)
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('file snapshots', () => {
  it('keeps identical file paths, in-flight reads and edits isolated by Runner', async () => {
    const local = getRunnerFileSnapshots('local')
    const remote = getRunnerFileSnapshots('remote')
    const localRead = deferredRead()
    vi.spyOn(getRunnerApi('local'), 'fileContent').mockReturnValue(localRead.promise)
    vi.spyOn(getRunnerApi('remote'), 'fileContent').mockResolvedValue(saved)

    const pending = local.readFileSnapshot(path)
    expect(await remote.readFileSnapshot(path)).toBe(saved)
    expect(local.getFileSnapshot(path)).toBeNull()
    localRead.resolve(initial)
    await pending
    local.fileDrafts.set(path, { text: 'unsaved', base: initial })
    local.savingFiles.add(path)
    expect(local.getFileSnapshot(path)).toBe(initial)
    expect(remote.getFileSnapshot(path)).toBe(saved)
    expect(local.isFileSaving(path)).toBe(true)
    expect(remote.hasFileEdits(path)).toBe(false)
  })

  it('invalidates descendants and protects drafts across both hidden views on the correct Runner', async () => {
    const local = getRunnerFileSnapshots('folder-local')
    const remote = getRunnerFileSnapshots('folder-remote')
    const child = '/repo/src/nested/a.ts'
    local.fileDrafts.set(child, { text: 'draft', base: initial })
    expect(local.hasFileEdits('/repo/src', true)).toBe(true)
    expect(local.hasFileEdits('/repo/src-other', true)).toBe(false)
    expect(remote.hasFileEdits('/repo/src', true)).toBe(false)
    local.rememberFileSnapshot(child, initial)
    remote.rememberFileSnapshot(child, initial)
    vi.spyOn(getRunnerApi('folder-local'), 'files').mockResolvedValue({ data: [] })
    await local.readDirectorySnapshot('/repo/src/nested', false, true)
    await local.readDirectorySnapshot('/repo/src/nested')
    local.invalidateFileSnapshot('/repo/src', true)
    local.invalidateDirectorySnapshot('/repo/src', true)
    expect(local.getFileSnapshot(child)).toBeNull()
    expect(remote.getFileSnapshot(child)).toBe(initial)
    expect(local.getDirectorySnapshot('/repo/src/nested')).toBeNull()
    expect(local.getDirectorySnapshot('/repo/src/nested', true)).toBeNull()
    local.clearFileSnapshots()
    remote.clearFileSnapshots()
  })

  it('shares concurrent reads, reuses fresh content and preserves identity when revalidated', async () => {
    vi.useFakeTimers()
    const request = vi.spyOn(api, 'fileContent').mockResolvedValue({ ...initial })
    const pending = readFileSnapshot(path)
    expect(readFileSnapshot(path)).toBe(pending)
    const snapshot = await pending
    expect(await readFileSnapshot(path)).toBe(snapshot)
    expect(request).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(2_001)
    expect(await readFileSnapshot(path)).toBe(snapshot)
    expect(request).toHaveBeenCalledTimes(2)

    await readFileSnapshot(path, true)
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('preserves saved content when an earlier read finishes afterwards', async () => {
    const { promise, resolve } = deferredRead()
    vi.spyOn(api, 'fileContent').mockReturnValue(promise)
    const pending = readFileSnapshot(path)
    rememberFileSnapshot(path, saved)
    resolve(initial)
    expect(await pending).toBe(saved)
    expect(getFileSnapshot(path)).toBe(saved)
  })

  it('discards revoked snapshots and drops pending reads when the cache is cleared', async () => {
    rememberFileSnapshot(path, initial)
    const request = vi.spyOn(api, 'fileContent').mockRejectedValue(new ApiError('forbidden', 403))
    await expect(readFileSnapshot(path, true)).rejects.toThrow('forbidden')
    expect(getFileSnapshot(path)).toBeNull()

    const { promise, resolve } = deferredRead()
    request.mockReturnValue(promise)
    const pending = readFileSnapshot(path)
    clearFileSnapshots()
    resolve(initial)
    await pending
    expect(getFileSnapshot(path)).toBeNull()
  })
})

describe('directory snapshots', () => {
  const root = '/workspace'
  const entries: FileEntry[] = [
    { path: '/workspace/main.ts', name: 'main.ts', type: 'file', size: 5 },
    { path: '/workspace/next', name: 'next', type: 'directory' },
  ]

  it('deduplicates concurrent requests, uses a fresh directory and preserves identical row references', async () => {
    vi.useFakeTimers()
    const request = vi.spyOn(api, 'files').mockImplementation(async () => ({
      data: entries.map((entry) => ({ ...entry })),
    }))
    const pending = readDirectorySnapshot(root)
    expect(readDirectorySnapshot(root)).toBe(pending)
    const snapshot = await pending
    expect(await readDirectorySnapshot(root)).toBe(snapshot)
    expect(request).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(5_001)
    expect(await readDirectorySnapshot(root)).toBe(snapshot)
    expect(request).toHaveBeenCalledTimes(2)

    request.mockResolvedValue({ data: [{ ...entries[0], size: 10 }, { ...entries[1] }] })
    const refreshed = await readDirectorySnapshot(root, true)
    expect(request).toHaveBeenCalledTimes(3)
    expect(refreshed[0]).not.toBe(snapshot[0])
    expect(refreshed[1]).toBe(snapshot[1])
    expect(refreshed[0].size).toBe(10)
  })

  it('invalidates a directory when saved file metadata changes and when access is revoked', async () => {
    const request = vi.spyOn(api, 'files').mockResolvedValue({ data: entries })
    await readDirectorySnapshot(root)
    invalidateDirectorySnapshot(root)
    expect(getDirectorySnapshot(root)).toBeNull()
    await readDirectorySnapshot(root)
    expect(request).toHaveBeenCalledTimes(2)

    request.mockRejectedValue(new ApiError('forbidden', 403))
    await expect(readDirectorySnapshot(root, true)).rejects.toThrow('forbidden')
    expect(getDirectorySnapshot(root)).toBeNull()
  })

  it('keeps visible-only and hidden-inclusive listings separate and invalidates both', async () => {
    const hidden: FileEntry = { path: '/workspace/.hidden', name: '.hidden', type: 'directory' }
    const request = vi.spyOn(api, 'files').mockImplementation(async (_, showHidden) => ({
      data: showHidden ? [...entries, hidden] : entries,
    }))
    const [visible, full] = await Promise.all([readDirectorySnapshot(root), readDirectorySnapshot(root, false, true)])
    expect(visible).toEqual(entries)
    expect(full).toContainEqual(hidden)
    expect(getDirectorySnapshot(root)).toBe(visible)
    expect(getDirectorySnapshot(root, true)).toBe(full)
    expect(request).toHaveBeenCalledTimes(2)
    invalidateDirectorySnapshot(root)
    expect(getDirectorySnapshot(root)).toBeNull()
    expect(getDirectorySnapshot(root, true)).toBeNull()
  })

  it('does not let a cleared or invalidated request repopulate the cache', async () => {
    let finish!: (response: { data: FileEntry[] }) => void
    const request = vi.spyOn(api, 'files').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const pending = readDirectorySnapshot(root)
    invalidateDirectorySnapshot(root)
    finish({ data: entries })
    await pending
    expect(getDirectorySnapshot(root)).toBeNull()

    const afterInvalidation = readDirectorySnapshot(root)
    clearFileSnapshots()
    finish({ data: entries })
    await afterInvalidation
    expect(getDirectorySnapshot(root)).toBeNull()
    expect(request).toHaveBeenCalledTimes(2)
  })
})
