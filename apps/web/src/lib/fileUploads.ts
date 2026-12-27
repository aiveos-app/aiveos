import { useSyncExternalStore } from 'react'
import {
  FILE_UPLOAD_BATCH_SIZE,
  FILE_UPLOAD_CONCURRENCY,
  FILE_UPLOAD_ID,
  type FileEntry,
  type FileUploadConflict,
  type FileUploadPolicy,
  type FileUploadRequest,
  type FileUploadSource,
  type FileUploadStatus,
} from '@aiveos/protocol'
import { ApiError, getRunnerApi } from './api'
import { matchesFilePath } from './fileLink'
import { getRunnerFileSnapshots } from './fileSnapshots'
import { subscribeRunnerSnapshot, useRunnerSnapshot } from './runnerSnapshot'
import { isRunnerWorkbenchEnabled, registerLogoutCleanup, runnerWorkbenchSignal, workbenchNamespace } from './runtime'
import { newUploadId, UploadTransport, type UploadLink } from './uploadTransport'
import { parentPath } from './workspace'

export interface UploadDestination {
  runnerId: string
  runnerName: string
  directory: string
}

export type LocalUploadSource = FileUploadSource & { file?: File }
type Phase =
  | 'checking'
  | 'queued'
  | 'sending'
  | 'retrying'
  | 'saving'
  | 'conflict'
  | 'needsFile'
  | 'paused'
  | 'failed'
  | 'cancelling'
  | 'cancelled'
  | 'skipped'
  | 'complete'

export interface UploadJob extends UploadDestination, FileUploadSource {
  id: string
  batch: string
  modified?: number
  policy: FileUploadPolicy
  phase: Phase
  offset: number
  speed?: number
  link?: UploadLink
  error?: string
  conflict?: FileUploadConflict
  entry?: FileEntry
}

const STORAGE_KEY = 'aiveos.file-uploads.v1'
const EMPTY: UploadJob[] = []
const listenersByNamespace = new Map<string, UploadQueue>()
const completedListeners = new Set<(job: UploadJob) => void>()
const RETRIES = 6

export function uploadIsFinished(job: UploadJob): boolean {
  return job.phase === 'complete' || job.phase === 'cancelled' || job.phase === 'skipped'
}

const ERRORS: Record<string, string> = {
  runner_offline: '执行机离线',
  upload_tunnel_disconnected: '上传连接暂不可用',
  upload_path_forbidden: '目标目录不存在或无法访问',
  file_name_invalid: '目标系统不支持该名称',
  upload_invalid_entry: '文件名或相对路径无效',
  upload_disk_full: '执行机磁盘空间不足',
  upload_write_forbidden: '目标目录没有写入权限',
  upload_parent_conflict: '上级目录与已有文件冲突',
  upload_type_conflict: '同名条目是另一种类型',
  upload_name_conflict: '目标位置已有同名文件',
  upload_source_mismatch: '请选择名称、大小和修改时间一致的原文件',
  upload_not_found: '续传记录已过期，可以重新上传',
  unauthorized: '请重新登录后继续',
}

export function uploadErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && ERRORS[error.code]) return ERRORS[error.code]
    if (error.status === 404) return '执行机暂未提供此上传接口'
  }
  return '上传暂未完成，请重试'
}

function transient(error: unknown): boolean {
  return error instanceof ApiError ? [408, 429, 502, 503, 504].includes(error.status) : error instanceof TypeError
}

function waitForRetry(attempt: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener('abort', abort)
      resolve()
    }
    const abort = () => {
      window.clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = window.setTimeout(finish, Math.min(8000, 400 * 2 ** attempt))
    signal.addEventListener('abort', abort, { once: true })
  })
}

function loadJobs(key: string): UploadJob[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    if (!Array.isArray(stored)) return []
    return stored.flatMap((value) => {
      if (
        !value ||
        !FILE_UPLOAD_ID.test(value.id) ||
        typeof value.relativePath !== 'string' ||
        typeof value.directory !== 'string' ||
        typeof value.runnerId !== 'string'
      ) {
        return []
      }
      const job = value as UploadJob
      if (job.phase === 'conflict') return [job]
      if (job.phase === 'cancelling') return [{ ...job, error: '取消请求尚未确认，请重试' }]
      if (uploadIsFinished(job)) return []
      const needsFile = job.type === 'file' && job.offset < job.size
      return [{ ...job, speed: undefined, phase: needsFile ? 'needsFile' : 'paused' } as UploadJob]
    })
  } catch {
    return []
  }
}

export class UploadQueue {
  #jobs: UploadJob[]
  readonly #sources = new Map<string, File>()
  readonly #active = new Map<string, AbortController>()
  readonly #transports = new Map<string, UploadTransport>()
  readonly #listeners = new Set<() => void>()
  readonly #inactive = new AbortController()
  readonly #unsubscribe: () => void
  #persistTimer?: number
  #notifyTimer?: number

  constructor(private readonly storageKey: string) {
    this.#jobs = loadJobs(storageKey)
    this.#unsubscribe = subscribeRunnerSnapshot(() => this.#pauseUnavailableRunners())
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this.#persist)
  }

  #persist = () => {
    this.#persistTimer = undefined
    try {
      sessionStorage.setItem(this.storageKey, JSON.stringify(this.#jobs.filter((job) => !uploadIsFinished(job))))
    } catch {
      // The current tab can still upload when browser storage is unavailable.
    }
  }

  #set(jobs: UploadJob[]) {
    this.#jobs = jobs
    this.#notifyTimer ??= window.setTimeout(() => {
      this.#notifyTimer = undefined
      for (const listener of this.#listeners) listener()
    }, 50)
    this.#persistTimer ??= window.setTimeout(this.#persist, 250)
  }

  #change(id: string, patch: Partial<UploadJob>) {
    this.#set(this.#jobs.map((job) => (job.id === id ? { ...job, ...patch } : job)))
  }

  snapshot = () => this.#jobs

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  add(destination: UploadDestination, sources: LocalUploadSource[]) {
    if (!sources.length || !isRunnerWorkbenchEnabled(destination.runnerId)) return
    const batch = newUploadId()
    const jobs: UploadJob[] = sources.map(({ file, ...source }) => {
      const id = newUploadId()
      if (file) this.#sources.set(id, file)
      return {
        ...destination,
        ...source,
        id,
        batch,
        modified: file?.lastModified,
        offset: 0,
        phase: 'checking',
        policy: 'ask',
      }
    })
    this.#set([...this.#jobs, ...jobs])
    void this.#preflight(destination, jobs)
  }

  async #preflight(destination: UploadDestination, jobs: UploadJob[]) {
    const api = getRunnerApi(destination.runnerId)
    const availability = runnerWorkbenchSignal(destination.runnerId)
    const signal = availability ? AbortSignal.any([this.#inactive.signal, availability]) : this.#inactive.signal
    for (let index = 0; index < jobs.length && !signal.aborted; index += FILE_UPLOAD_BATCH_SIZE) {
      const slice = jobs.slice(index, index + FILE_UPLOAD_BATCH_SIZE)
      try {
        const { conflicts } = await this.#retry(
          () =>
            api.checkUploads(
              destination.directory,
              slice.map(({ relativePath, size, type }) => ({ relativePath, size, type })),
            ),
          signal,
        )
        const byName = new Map(conflicts.map((conflict) => [conflict.relativePath, conflict]))
        const ids = new Set(slice.map((job) => job.id))
        this.#set(
          this.#jobs.map((job) => {
            if (!ids.has(job.id) || job.phase !== 'checking') return job
            const conflict = byName.get(job.relativePath)
            if (conflict?.reason === 'invalid') return { ...job, phase: 'failed', error: ERRORS.upload_invalid_entry }
            return conflict ? { ...job, phase: 'conflict', conflict } : { ...job, phase: 'queued' }
          }),
        )
      } catch (error) {
        if (signal.aborted) return
        const ids = new Set(slice.map((job) => job.id))
        this.#set(
          this.#jobs.map((job) =>
            ids.has(job.id) && job.phase === 'checking'
              ? { ...job, phase: 'failed', error: uploadErrorText(error) }
              : job,
          ),
        )
      }
      this.#pump()
    }
  }

  #pump() {
    if (this.#inactive.signal.aborted) return
    const counts = new Map<string, number>()
    for (const job of this.#jobs) {
      if (this.#active.has(job.id)) counts.set(job.runnerId, (counts.get(job.runnerId) ?? 0) + 1)
    }
    const waiting = this.#jobs.filter((job) => job.phase === 'queued' && !this.#active.has(job.id))
    for (const job of waiting) {
      if (!isRunnerWorkbenchEnabled(job.runnerId)) continue
      const active = counts.get(job.runnerId) ?? 0
      if (active >= FILE_UPLOAD_CONCURRENCY) continue
      const controller = new AbortController()
      this.#active.set(job.id, controller)
      counts.set(job.runnerId, active + 1)
      void this.#run(job, controller.signal).finally(() => {
        this.#active.delete(job.id)
        this.#pump()
      })
    }
  }

  async #retry<T>(action: () => Promise<T>, signal: AbortSignal, onWait?: () => void): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      try {
        const result = await action()
        signal.throwIfAborted()
        return result
      } catch (error) {
        if (!transient(error) || attempt >= RETRIES) throw error
        onWait?.()
        await waitForRetry(attempt, signal)
      }
    }
  }

  #transport(runnerId: string) {
    let transport = this.#transports.get(runnerId)
    if (!transport) {
      transport = new UploadTransport(runnerId)
      this.#transports.set(runnerId, transport)
    }
    return transport
  }

  async #run(job: UploadJob, signal: AbortSignal) {
    const api = getRunnerApi(job.runnerId)
    const reconnecting = () => this.#change(job.id, { phase: 'retrying', speed: undefined })
    const request: FileUploadRequest = {
      id: job.id,
      directory: job.directory,
      relativePath: job.relativePath,
      type: job.type,
      size: job.size,
      policy: job.policy,
    }
    const transport = this.#transport(job.runnerId)
    if (job.type === 'file' && job.offset < job.size) void transport.prepare().catch(() => undefined)
    this.#change(job.id, { phase: 'sending', error: undefined, conflict: undefined })
    try {
      let status = await this.#retry(() => api.startUpload(request, signal), signal, reconnecting)
      const file = this.#sources.get(job.id)
      let failures = 0
      let speed = 0
      while (status.state === 'pending' && status.offset < job.size) {
        signal.throwIfAborted()
        if (!file) {
          this.#change(job.id, { phase: 'needsFile', offset: status.offset })
          return
        }
        const offset = status.offset
        const started = performance.now()
        const chunk = file.slice(offset, offset + transport.chunkBytes)
        const { link, result } = transport.send(job.id, offset, chunk, signal)
        this.#change(job.id, { phase: 'sending', link, offset })
        try {
          status = await result
          signal.throwIfAborted()
          if (status.offset <= offset || status.offset > job.size) throw new Error('invalid upload offset')
          failures = 0
          const rate = ((status.offset - offset) * 1000) / Math.max(1, performance.now() - started)
          speed = speed > 0 ? speed * 0.65 + rate * 0.35 : rate
          this.#change(job.id, { offset: status.offset, speed })
        } catch (error) {
          const offsetMismatch = error instanceof ApiError && error.code === 'upload_offset_mismatch'
          if ((!transient(error) && !offsetMismatch) || failures >= RETRIES) throw error
          reconnecting()
          if (!offsetMismatch) await waitForRetry(failures, signal)
          failures += 1
          status = await this.#retry(() => api.uploadStatus(job.id, signal), signal)
        }
      }
      if (status.state === 'pending') {
        this.#change(job.id, { phase: 'saving', offset: status.offset, speed: undefined })
        status = await this.#retry(() => api.completeUpload(job.id, job.policy, signal), signal, reconnecting)
      }
      this.#finish(job, status)
    } catch (error) {
      if (signal.aborted) return
      if (
        error instanceof ApiError &&
        ['upload_name_conflict', 'upload_type_conflict', 'upload_parent_conflict'].includes(error.code ?? '')
      ) {
        const reason =
          error.code === 'upload_name_conflict' ? 'exists' : error.code === 'upload_type_conflict' ? 'type' : 'parent'
        this.#change(job.id, {
          phase: 'conflict',
          speed: undefined,
          conflict: { relativePath: job.relativePath, reason, canReplace: reason === 'exists' },
        })
      } else {
        this.#change(job.id, { phase: 'failed', error: uploadErrorText(error), speed: undefined })
      }
    }
  }

  #finish(job: UploadJob, status: FileUploadStatus) {
    this.#sources.delete(job.id)
    const next = {
      ...job,
      phase: status.state === 'pending' ? ('paused' as const) : status.state,
      offset: status.offset,
      entry: status.entry,
    }
    this.#change(job.id, { phase: next.phase, offset: next.offset, entry: next.entry, speed: undefined })
    if (status.entry) {
      const snapshots = getRunnerFileSnapshots(job.runnerId)
      let directory = status.entry.type === 'directory' ? status.entry.path : parentPath(status.entry.path)
      while (matchesFilePath(directory, job.directory, true)) {
        snapshots.invalidateDirectorySnapshot(directory)
        const parent = parentPath(directory)
        if (parent === directory) break
        directory = parent
      }
      snapshots.invalidateFileSnapshot(status.entry.path, status.entry.type === 'directory')
      for (const listener of completedListeners) listener(next)
    }
  }

  resume(job: UploadJob, file?: File) {
    if (!isRunnerWorkbenchEnabled(job.runnerId)) return
    if (file) {
      if (
        file.name !== job.relativePath.split('/').at(-1) ||
        file.size !== job.size ||
        file.lastModified !== job.modified
      ) {
        this.#change(job.id, { phase: 'needsFile', error: ERRORS.upload_source_mismatch })
        return
      }
      this.#sources.set(job.id, file)
    }
    const needsFile = job.type === 'file' && job.offset < job.size && !this.#sources.has(job.id)
    this.#change(job.id, { phase: needsFile ? 'needsFile' : 'queued', error: undefined })
    this.#pump()
  }

  pause(job: UploadJob) {
    this.#active.get(job.id)?.abort()
    this.#change(job.id, { phase: 'paused', speed: undefined })
  }

  #pauseUnavailableRunners() {
    for (const [scope, transport] of this.#transports) {
      if (isRunnerWorkbenchEnabled(scope)) continue
      transport.close()
      this.#transports.delete(scope)
    }
    const paused = new Set<string>()
    for (const job of this.#jobs) {
      if (isRunnerWorkbenchEnabled(job.runnerId)) continue
      if (!['checking', 'queued', 'sending', 'retrying', 'saving'].includes(job.phase)) continue
      this.#active.get(job.id)?.abort()
      paused.add(job.id)
    }
    if (paused.size) {
      this.#set(this.#jobs.map((job) => (paused.has(job.id) ? { ...job, phase: 'paused', speed: undefined } : job)))
    }
  }

  choose(jobs: UploadJob[], policy: Exclude<FileUploadPolicy, 'ask'>) {
    for (const job of jobs) {
      if (job.phase !== 'conflict') continue
      if (policy === 'skip') {
        void this.cancel(job, true)
      } else if (job.conflict?.reason !== 'parent' && (policy !== 'replace' || job.conflict?.canReplace)) {
        this.#change(job.id, { policy })
        this.resume({ ...job, policy })
      }
    }
  }

  async cancel(job: UploadJob, skipped = false) {
    this.#active.get(job.id)?.abort()
    this.#change(job.id, { phase: 'cancelling', error: undefined, speed: undefined })
    try {
      const status = await getRunnerApi(job.runnerId).cancelUpload(job.id)
      if (!this.#inactive.signal.aborted)
        this.#finish(job, skipped && status.state === 'cancelled' ? { ...status, state: 'skipped' } : status)
    } catch (error) {
      if (this.#inactive.signal.aborted) return
      if (error instanceof ApiError && error.status === 404) {
        this.#finish(job, { state: skipped ? 'skipped' : 'cancelled', offset: 0 })
      } else this.#change(job.id, { phase: 'cancelling', error: '取消请求尚未确认，请重试' })
    }
  }

  clearFinished() {
    this.#set(this.#jobs.filter((job) => !uploadIsFinished(job)))
  }

  close() {
    this.#unsubscribe()
    this.#inactive.abort()
    for (const controller of this.#active.values()) controller.abort()
    for (const transport of this.#transports.values()) transport.close()
    this.#sources.clear()
    window.removeEventListener('pagehide', this.#persist)
    window.clearTimeout(this.#persistTimer)
    window.clearTimeout(this.#notifyTimer)
    try {
      sessionStorage.removeItem(this.storageKey)
    } catch {
      // Storage can be blocked along with sign-out.
    }
  }
}

export function fileUploadQueue() {
  const namespace = workbenchNamespace()
  let queue = listenersByNamespace.get(namespace)
  if (!queue) {
    queue = new UploadQueue(STORAGE_KEY + '.' + namespace)
    listenersByNamespace.set(namespace, queue)
  }
  return queue
}

export function useFileUploads() {
  const queue = fileUploadQueue()
  useRunnerSnapshot()
  const jobs = useSyncExternalStore(queue.subscribe, queue.snapshot, () => EMPTY)
  return jobs.filter((job) => isRunnerWorkbenchEnabled(job.runnerId))
}

export function onFileUploaded(listener: (job: UploadJob) => void) {
  completedListeners.add(listener)
  return () => completedListeners.delete(listener)
}

export function clearFileUploads() {
  for (const queue of listenersByNamespace.values()) queue.close()
  listenersByNamespace.clear()
}

registerLogoutCleanup(clearFileUploads)
