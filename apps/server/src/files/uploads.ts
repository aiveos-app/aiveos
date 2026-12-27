import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { FileEntry } from '@aiveos/protocol'
import {
  FILE_UPLOAD_BATCH_SIZE,
  FILE_UPLOAD_CHUNK_BYTES,
  FILE_UPLOAD_CONCURRENCY,
  FILE_UPLOAD_ID,
  FILE_UPLOAD_PART_NAME,
  type FileUploadConflict,
  type FileUploadPolicy,
  type FileUploadRequest,
  type FileUploadSource,
  type FileUploadStatus,
} from '@aiveos/protocol/file-upload'
import { resolveDirectory, resolveInside, validateNewEntryName, WorkspaceError } from './workspace.js'

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000
const HANDLE_IDLE_MS = 15_000

function uploadError(code: string, status = 400) {
  return new WorkspaceError(code, status, code)
}

function errorCode(error: unknown) {
  return (error as NodeJS.ErrnoException).code
}

function absent(error: unknown) {
  if (errorCode(error) !== 'ENOENT') throw error
  return undefined
}

export function uploadFailure(error: unknown) {
  if (error instanceof WorkspaceError)
    return { status: error.status, body: { error: error.code ?? 'upload_path_forbidden' } }
  if (errorCode(error) === 'ENOSPC' || errorCode(error) === 'EDQUOT')
    return { status: 507, body: { error: 'upload_disk_full' } }
  if (['EACCES', 'EPERM', 'EROFS'].includes(errorCode(error) ?? ''))
    return { status: 403, body: { error: 'upload_write_forbidden' } }
  if (errorCode(error) === 'ENOTDIR') return { status: 409, body: { error: 'upload_parent_conflict' } }
  return { status: 500, body: { error: 'upload_failed' } }
}

type UploadRecord = FileUploadRequest & {
  partId: string
  state: FileUploadStatus['state']
  entry?: FileEntry
  publishing?: { path: string; dev: number; ino: number }
}

function checkSource(source: FileUploadSource) {
  if (
    typeof source?.relativePath !== 'string' ||
    !source.relativePath ||
    source.relativePath.length > 4096 ||
    (source.type !== 'file' && source.type !== 'directory') ||
    !Number.isSafeInteger(source.size) ||
    source.size < 0 ||
    (source.type === 'directory' && source.size !== 0)
  ) {
    throw uploadError('upload_invalid_entry')
  }
  for (const component of source.relativePath.split('/')) {
    validateNewEntryName(component)
    if (FILE_UPLOAD_PART_NAME.test(component)) throw uploadError('upload_invalid_entry')
  }
}

function checkPolicy(policy: unknown): asserts policy is FileUploadPolicy {
  if (policy !== 'ask' && policy !== 'skip' && policy !== 'keepBoth' && policy !== 'replace')
    throw uploadError('upload_invalid_policy')
}

interface CachedUploadHandle {
  handle: fs.FileHandle
  record: UploadRecord
  offset: number
  timer: NodeJS.Timeout
}

export class FileUploadStore {
  readonly #records: string
  readonly #locks = new Map<string, Promise<unknown>>()
  readonly #handles = new Map<string, CachedUploadHandle>()
  #activeChunks = 0

  constructor(
    stateDirectory: string,
    private readonly roots: () => string[],
  ) {
    this.#records = path.join(stateDirectory, 'file-uploads')
  }

  async #closeHandle(id: string): Promise<void> {
    const entry = this.#handles.get(id)
    if (!entry) return
    this.#handles.delete(id)
    clearTimeout(entry.timer)
    await entry.handle.close().catch(() => undefined)
  }

  #cacheHandle(id: string, handle: fs.FileHandle, record: UploadRecord, offset: number): void {
    const scheduleClose = () => {
      const timer = setTimeout(() => {
        void this.#exclusive(id, () => this.#closeHandle(id)).catch(() => undefined)
      }, HANDLE_IDLE_MS)
      timer.unref?.()
      return timer
    }
    this.#handles.set(id, { handle, record, offset, timer: scheduleClose() })
  }

  async close(): Promise<void> {
    const ids = [...this.#handles.keys()]
    await Promise.all(ids.map((id) => this.#closeHandle(id)))
  }

  #recordPath(id: string) {
    if (typeof id !== 'string' || !FILE_UPLOAD_ID.test(id)) throw uploadError('upload_invalid_id')
    return path.join(this.#records, id + '.json')
  }

  #exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.#recordPath(id)
    const previous = this.#locks.get(id) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(work)
    this.#locks.set(id, next)
    return next.finally(() => {
      if (this.#locks.get(id) === next) this.#locks.delete(id)
    })
  }

  async #get(id: string): Promise<UploadRecord | undefined> {
    const text = await fs.readFile(this.#recordPath(id), 'utf8').catch(absent)
    return text === undefined ? undefined : JSON.parse(text)
  }

  async #read(id: string): Promise<UploadRecord> {
    const record = await this.#get(id)
    if (!record) throw uploadError('upload_not_found', 404)
    return record
  }

  async #save(record: UploadRecord): Promise<void> {
    await fs.mkdir(this.#records, { recursive: true, mode: 0o700 })
    const target = this.#recordPath(record.id)
    const temporary = target + '.' + crypto.randomBytes(8).toString('hex') + '.tmp'
    try {
      await fs.writeFile(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
      await fs.rename(temporary, target)
    } finally {
      await fs.unlink(temporary).catch(() => undefined)
    }
  }

  #target(directory: string, relativePath: string): string {
    const root = resolveInside(this.roots(), directory)
    return resolveInside([root], path.join(root, relativePath))
  }

  #part(record: UploadRecord): string {
    const target = this.#target(record.directory, record.relativePath)
    return resolveInside(
      [record.directory],
      path.join(path.dirname(target), '.aiveos-upload-' + record.partId + '.part'),
    )
  }

  async #conflict(directory: string, source: FileUploadSource): Promise<FileUploadConflict | undefined> {
    const target = this.#target(directory, source.relativePath)
    try {
      const existing = await fs.lstat(target).catch(absent)
      if (!existing || (source.type === 'directory' && existing.isDirectory())) return
      const canReplace = source.type === 'file' && existing.isFile()
      return { relativePath: source.relativePath, reason: canReplace ? 'exists' : 'type', canReplace }
    } catch (error) {
      if (errorCode(error) !== 'ENOTDIR') throw error
      return { relativePath: source.relativePath, reason: 'parent', canReplace: false }
    }
  }

  async check(directory: string, sources: FileUploadSource[]): Promise<FileUploadConflict[]> {
    if (!Array.isArray(sources) || sources.length > FILE_UPLOAD_BATCH_SIZE) throw uploadError('upload_invalid_batch')
    const root = await resolveDirectory(this.roots(), directory)
    const conflicts = await Promise.all(
      sources.map(async (source) => {
        try {
          checkSource(source)
        } catch (error) {
          if (typeof source?.relativePath === 'string' && error instanceof WorkspaceError) {
            return { relativePath: source.relativePath, reason: 'invalid', canReplace: false } as const
          }
          throw error
        }
        try {
          return await this.#conflict(root, source)
        } catch (error) {
          if (error instanceof WorkspaceError && error.status === 403) {
            return { relativePath: source.relativePath, reason: 'parent', canReplace: false } as const
          }
          throw error
        }
      }),
    )
    return conflicts.filter((item) => item !== undefined)
  }

  async #snapshot(record: UploadRecord): Promise<FileUploadStatus> {
    this.#target(record.directory, record.relativePath)
    if (record.state !== 'pending') {
      if (record.state === 'complete' && record.type === 'file') {
        await fs.unlink(this.#part(record)).catch(absent)
      }
      return { state: record.state, entry: record.entry, offset: record.state === 'complete' ? record.size : 0 }
    }
    if (record.publishing) {
      const published = resolveInside([record.directory], record.publishing.path)
      const found = await fs.lstat(published).catch(absent)
      if (found?.isFile() && found.dev === record.publishing.dev && found.ino === record.publishing.ino) {
        return this.#finish(record, published)
      }
    }
    const partial = await fs.lstat(this.#part(record)).catch(absent)
    if (partial && (!partial.isFile() || partial.size > record.size)) throw uploadError('upload_invalid_partial', 409)
    return { state: 'pending', offset: partial?.size ?? 0 }
  }

  async #finish(record: UploadRecord, target: string): Promise<FileUploadStatus> {
    const entry: FileEntry = {
      path: target,
      name: path.basename(target),
      type: record.type,
      ...(record.type === 'file' ? { size: record.size } : {}),
    }
    // The publishing record survives a crash between the file operation and
    // this write. A retry recognizes the same inode at the published name.
    await this.#save({ ...record, entry, state: 'complete', publishing: undefined })
    if (record.type === 'file') await fs.unlink(this.#part(record)).catch(absent)
    return { state: 'complete', offset: record.size, entry }
  }

  status(id: string): Promise<FileUploadStatus> {
    return this.#exclusive(id, async () => this.#snapshot(await this.#read(id)))
  }

  start(request: FileUploadRequest): Promise<FileUploadStatus> {
    checkSource(request)
    checkPolicy(request.policy)
    return this.#exclusive(request.id, async () => {
      const directory = await resolveDirectory(this.roots(), request.directory)
      const previous = await this.#get(request.id)
      if (previous) {
        if (
          previous.directory !== directory ||
          previous.relativePath !== request.relativePath ||
          previous.size !== request.size ||
          previous.type !== request.type
        ) {
          throw uploadError('upload_id_conflict', 409)
        }
        return this.#snapshot(previous)
      }
      const record: UploadRecord = {
        id: request.id,
        partId: crypto.randomBytes(16).toString('hex'),
        directory,
        relativePath: request.relativePath,
        size: request.size,
        type: request.type,
        policy: request.policy,
        state: 'pending',
      }
      const conflict = await this.#conflict(directory, record)
      if (conflict && request.policy === 'skip') {
        await this.#save({ ...record, state: 'skipped' })
        return { state: 'skipped', offset: 0 }
      }
      this.#allowConflict(conflict, request.policy)
      await this.#save(record)
      return { state: 'pending', offset: 0 }
    })
  }

  #allowConflict(conflict: FileUploadConflict | undefined, policy: FileUploadPolicy): void {
    if (!conflict) return
    if (conflict.reason === 'parent') throw uploadError('upload_parent_conflict', 409)
    if (policy === 'keepBoth' || (policy === 'replace' && conflict.canReplace)) return
    throw uploadError(conflict.canReplace ? 'upload_name_conflict' : 'upload_type_conflict', 409)
  }

  async #openPart(part: string) {
    const existing = await fs.lstat(part).catch(absent)
    if (existing && !existing.isFile()) throw uploadError('upload_invalid_partial', 409)
    return fs.open(part, existing ? 'r+' : 'wx+', 0o600)
  }

  async append(id: string, offset: number, bytes: Uint8Array): Promise<FileUploadStatus> {
    if (!Number.isSafeInteger(offset) || offset < 0 || bytes.length < 1 || bytes.length > FILE_UPLOAD_CHUNK_BYTES)
      throw uploadError('upload_invalid_chunk')
    if (this.#activeChunks >= FILE_UPLOAD_CONCURRENCY) throw uploadError('upload_busy', 429)
    this.#activeChunks += 1
    try {
      return await this.#exclusive(id, async () => {
        const writeChunk = async (handle: fs.FileHandle) => {
          let written = 0
          while (written < bytes.length) {
            const result = await handle.write(bytes, written, bytes.length - written, offset + written)
            if (result.bytesWritten === 0) throw uploadError('upload_failed', 500)
            written += result.bytesWritten
          }
        }

        const cached = this.#handles.get(id)
        if (cached && cached.offset === offset) {
          if (bytes.length > cached.record.size - offset) throw uploadError('upload_invalid_chunk')
          clearTimeout(cached.timer)
          try {
            await writeChunk(cached.handle)
          } catch (error) {
            await cached.handle.truncate(offset).catch(() => undefined)
            await this.#closeHandle(id)
            throw error
          }
          const nextOffset = offset + bytes.length
          if (nextOffset >= cached.record.size) {
            await this.#closeHandle(id)
          } else {
            cached.offset = nextOffset
            cached.timer = setTimeout(() => {
              void this.#exclusive(id, () => this.#closeHandle(id)).catch(() => undefined)
            }, HANDLE_IDLE_MS)
            cached.timer.unref?.()
          }
          return { state: 'pending', offset: nextOffset }
        }

        if (cached) await this.#closeHandle(id)

        const record = await this.#read(id)
        const status = await this.#snapshot(record)
        if (status.state === 'complete') return status
        if (status.state !== 'pending' || record.type !== 'file') throw uploadError('upload_inactive', 409)
        if (status.offset !== offset) throw uploadError('upload_offset_mismatch', 409)
        if (bytes.length > record.size - offset) throw uploadError('upload_invalid_chunk')
        const part = this.#part(record)
        await fs.mkdir(path.dirname(part), { recursive: true })
        const handle = await this.#openPart(part)
        let keepOpen = false
        try {
          await writeChunk(handle)
          const nextOffset = offset + bytes.length
          if (nextOffset < record.size) {
            this.#cacheHandle(id, handle, record, nextOffset)
            keepOpen = true
          }
          return { state: 'pending', offset: nextOffset }
        } catch (error) {
          await handle.truncate(offset).catch(() => undefined)
          throw error
        } finally {
          if (!keepOpen) await handle.close()
        }
      })
    } finally {
      this.#activeChunks -= 1
    }
  }

  complete(id: string, choice?: FileUploadPolicy): Promise<FileUploadStatus> {
    if (choice !== undefined) checkPolicy(choice)
    return this.#exclusive(id, async () => {
      await this.#closeHandle(id)
      const record = await this.#read(id)
      const status = await this.#snapshot(record)
      if (status.state !== 'pending') return status
      if (status.offset !== record.size) throw uploadError('upload_incomplete', 409)
      const policy = choice ?? record.policy
      const conflict = await this.#conflict(record.directory, record)
      if (conflict && policy === 'skip') return this.#discard(record, 'skipped')
      this.#allowConflict(conflict, policy)
      const original = this.#target(record.directory, record.relativePath)
      const part = this.#part(record)
      await fs.mkdir(path.dirname(original), { recursive: true })
      if (record.type === 'file' && record.size === 0) {
        const handle = await this.#openPart(part)
        await handle.close()
      }
      const stamp = record.type === 'file' ? await fs.lstat(part) : undefined
      const parsed = path.parse(original)
      for (let suffix = 0; ; suffix++) {
        const name = suffix === 0 ? original : path.join(parsed.dir, parsed.name + ' (' + suffix + ')' + parsed.ext)
        const target = resolveInside([record.directory], name)
        try {
          if (stamp) {
            await this.#save({ ...record, policy, publishing: { path: target, dev: stamp.dev, ino: stamp.ino } })
            const existing = await fs.lstat(target).catch(absent)
            if (policy === 'replace' && existing) {
              if (!existing.isFile()) throw uploadError('upload_type_conflict', 409)
              if (process.platform !== 'win32') await fs.chmod(part, existing.mode & 0o777)
              await fs.rename(part, target)
            } else {
              if (process.platform !== 'win32') await fs.chmod(part, 0o666 & ~process.umask())
              // An exclusive link publishes the fully written inode in one
              // operation and also rejects a destination created concurrently.
              await fs.link(part, target)
            }
          } else {
            await fs.mkdir(target).catch(async (error: unknown) => {
              if (suffix !== 0 || errorCode(error) !== 'EEXIST' || !(await fs.lstat(target)).isDirectory()) throw error
            })
          }
          return this.#finish(record, target)
        } catch (error) {
          if (!['EEXIST', 'EISDIR', 'ENOTEMPTY'].includes(errorCode(error) ?? '')) throw error
          if (policy === 'keepBoth') continue
          if (policy === 'skip') return this.#discard(record, 'skipped')
          throw uploadError('upload_name_conflict', 409)
        }
      }
    })
  }

  async #discard(record: UploadRecord, state: 'skipped' | 'cancelled'): Promise<FileUploadStatus> {
    if (record.type === 'file') await fs.unlink(this.#part(record)).catch(absent)
    await this.#save({ ...record, state, publishing: undefined })
    return { state, offset: 0 }
  }

  cancel(id: string): Promise<FileUploadStatus> {
    return this.#exclusive(id, async () => {
      await this.#closeHandle(id)
      const record = await this.#read(id)
      const status = await this.#snapshot(record)
      return status.state === 'pending' ? this.#discard(record, 'cancelled') : status
    })
  }

  async expire(): Promise<void> {
    const files = await fs.readdir(this.#records).catch(absent)
    for (const file of files ?? []) {
      const id = file.slice(0, -5)
      if (!file.endsWith('.json') || !FILE_UPLOAD_ID.test(id) || this.#locks.has(id)) continue
      const filename = this.#recordPath(id)
      const time = (await fs.stat(filename).catch(absent))?.mtimeMs
      if (time === undefined || Date.now() - time < RETENTION_MS) continue
      await this.#exclusive(id, async () => {
        const record = await this.#get(id)
        if (!record) return
        if (record.type === 'file') {
          const part = this.#part(record)
          const partial = await fs.lstat(part).catch(absent)
          if (record.state === 'pending' && partial && Date.now() - partial.mtimeMs < RETENTION_MS) return
          await fs.unlink(part).catch(absent)
        }
        await fs.unlink(filename).catch(absent)
      }).catch(() => undefined)
    }
  }
}
