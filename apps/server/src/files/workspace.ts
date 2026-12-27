/**
 * Filesystem operations for the runner and explicitly scoped document stores.
 */
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import type { Dirent } from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import type { FileContent, FileEntry } from '@aiveos/protocol'
import { FILE_UPLOAD_PART_NAME } from '@aiveos/protocol/file-upload'
import { applyEol, detectEol, toLf } from './eol.js'
import { matchesIfNoneMatch, resolveInside, WorkspaceError } from './pathGuard.js'

export {
  clearWorkspaceCache,
  mountedFilesystemRoots,
  resolveDirectory,
  resolveInside,
  resolveNativeDirectory,
  WorkspaceError,
  workspaceAccessRoots,
} from './pathGuard.js'
export {
  createWorkspaceEntry,
  deleteWorkspaceFile,
  gitDiff,
  moveWorkspaceEntry,
  renameWorkspaceFile,
  validateNewEntryName,
} from './workspaceManage.js'

const LIST_DIR_STAT_CONCURRENCY = 32
const MAX_FILE_BYTES = 512 * 1024
const MAX_IMAGE_BYTES = 10 * 1024 * 1024

const IMAGE_MIMES: ReadonlyMap<string, string> = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
  ['.ico', 'image/x-icon'],
  ['.avif', 'image/avif'],
])

/** Windows marks hidden entries with an attribute independent of the file name. */
function windowsHiddenEntries(directory: string): Promise<Set<string>> {
  return new Promise((resolve) => {
    execFile(
      'cmd.exe',
      ['/u', '/c', 'dir', '/a:h', '/b'],
      {
        cwd: directory,
        windowsHide: true,
        encoding: 'utf16le',
        timeout: 10_000,
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, output) => {
        if (error) {
          // `dir /a:h /b` exits with code 1 ("File Not Found") when there are
          // no hidden entries, and any other spawn failure degrades gracefully.
          resolve(new Set<string>())
          return
        }
        const cleaned = output.replace(/^\uFEFF/, '')
        const hidden = new Set<string>()
        for (const line of cleaned.split(/\r?\n/)) {
          const name = line.trim()
          if (name) hidden.add(name)
        }
        resolve(hidden)
      },
    )
  })
}

export async function listDirectory(
  roots: string[],
  dirPath: string,
  opts: { showHidden?: boolean } = {},
): Promise<FileEntry[]> {
  const dir = resolveInside(roots, dirPath)
  // The encoding has to be explicit: without it @types/node widens the result
  // to Dirent<Buffer> and every `entry.name` becomes a Buffer.
  let entries: Dirent<string>[]
  let hiddenEntries: Set<string> | undefined
  try {
    entries = await fs.readdir(dir, { withFileTypes: true, encoding: 'utf8' })
    if (!opts.showHidden && process.platform === 'win32') hiddenEntries = await windowsHiddenEntries(dir)
  } catch (err) {
    throw new WorkspaceError(`cannot read directory: ${(err as Error).message}`, 404)
  }

  const visible = entries.filter(
    (entry) =>
      !FILE_UPLOAD_PART_NAME.test(entry.name) &&
      (opts.showHidden || (!entry.name.startsWith('.') && !hiddenEntries?.has(entry.name))),
  )

  const out: FileEntry[] = new Array(visible.length)
  let nextIndex = 0
  const workerCount = Math.min(LIST_DIR_STAT_CONCURRENCY, visible.length)

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < visible.length) {
        const index = nextIndex++
        const entry = visible[index]
        if (!entry) continue
        const full = path.join(dir, entry.name)
        let isDirectory = entry.isDirectory()
        let size: number | undefined
        if (entry.isFile() || entry.isSymbolicLink()) {
          try {
            if (entry.isSymbolicLink()) resolveInside(roots, full)
            const stat = await fs.stat(full)
            isDirectory = stat.isDirectory()
            if (stat.isFile()) size = stat.size
          } catch {
            /* races are fine */
          }
        }
        out[index] = {
          name: entry.name,
          path: full,
          type: isDirectory ? 'directory' : 'file',
          size,
        }
      }
    }),
  )

  out.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return out
}

/** Read a browser-supported raster image within the workspace preview limit. */
export async function readFileImage(
  roots: string[],
  filePath: string,
  opts?: { ifNoneMatch?: string },
): Promise<
  { mime: string; etag: string; body: Buffer; notModified?: false } | { mime: string; etag: string; notModified: true }
> {
  const file = resolveInside(roots, filePath)
  const mime = IMAGE_MIMES.get(path.extname(file).toLowerCase())
  if (!mime) throw new WorkspaceError('unsupported image format', 415)
  const stat = await fs.stat(file).catch(() => null)
  if (!stat?.isFile()) throw new WorkspaceError('not a file', 404)
  if (stat.size > MAX_IMAGE_BYTES) throw new WorkspaceError('image is larger than 10 MB', 413)

  const etag = `"${stat.size}-${stat.mtimeMs}"`
  if (opts?.ifNoneMatch && matchesIfNoneMatch(opts.ifNoneMatch, etag)) {
    return { mime, etag, notModified: true }
  }

  const handle = await fs.open(file, 'r')
  try {
    // Bound the read even if an agent is simultaneously writing the file.
    const buffer = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset > stat.size) throw new WorkspaceError('image changed while being read', 409, 'file_changed')
    return { mime, etag, body: buffer.subarray(0, offset) }
  } finally {
    await handle.close()
  }
}

/** Short digest used as `FileContent.rev`; 64 bits is far past what a
 *  concurrent-edit window needs. */
function revisionOf(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16)
}

export async function readFileText(roots: string[], filePath: string): Promise<FileContent> {
  const file = resolveInside(roots, filePath)
  const stat = await fs.stat(file).catch(() => null)
  if (!stat?.isFile()) throw new WorkspaceError('not a file', 404)

  const truncated = stat.size > MAX_FILE_BYTES
  const handle = await fs.open(file, 'r')
  try {
    const length = truncated ? MAX_FILE_BYTES : stat.size
    const buf = Buffer.alloc(length)
    await handle.read(buf, 0, length, 0)
    // Reject obvious binaries rather than shipping garbage to the client.
    if (buf.includes(0)) throw new WorkspaceError('binary file', 415)
    return {
      path: file,
      text: buf.toString('utf8'),
      truncated,
      bytes: stat.size,
      // Omitted for a truncated read: the digest would cover the prefix only,
      // so a save would be compared against something that is not the file.
      // That file cannot be saved anyway (see `writeFileText`).
      ...(truncated ? {} : { rev: revisionOf(buf) }),
    }
  } finally {
    await handle.close()
  }
}

/** Counter making each temp file name unique within this process. */
let tempCounter = 0

/**
 * Replace a file's contents, atomically, preserving its line endings.
 *
 * The contract is deliberately narrow: this edits a file that exists. It never
 * creates one (a typo in a path must not litter the repository) and never
 * touches anything the read side would refuse.
 */
export async function writeFileText(
  roots: string[],
  opts: { path: string; text: string; rev?: string },
): Promise<FileContent> {
  const file = resolveInside(roots, opts.path)
  const stat = await fs.stat(file).catch(() => null)
  // A directory, or nothing at all, is a 404 rather than a 400: from the
  // caller's point of view the thing they meant to save does not exist.
  if (!stat?.isFile()) throw new WorkspaceError('not a file', 404)
  // The same ceiling as the read, checked independently rather than assumed
  // from the client. A truncated read cannot be saved at all: the text the
  // phone holds is a prefix, so saving it would delete the file's tail.
  if (stat.size > MAX_FILE_BYTES) {
    throw new WorkspaceError(`file is larger than ${Math.round(MAX_FILE_BYTES / 1024)} KB and cannot be edited`, 413)
  }

  const current = await fs.readFile(file)

  // Optimistic concurrency, and it is not a nicety: an agent is normally
  // editing this same tree. Without the check, one save from a phone that had
  // the file open while the agent worked silently reverts all of it.
  if (opts.rev !== undefined && opts.rev !== revisionOf(current)) {
    throw new WorkspaceError('the file changed on disk since it was opened', 409, 'file_changed')
  }

  // Same two refusals as the read, restated for the write: a file we would not
  // show is not a file we may overwrite with text that came from a textarea.
  if (current.includes(0)) throw new WorkspaceError('binary file', 415)
  const decoded = current.toString('utf8')
  // The one silent encoding failure there is: bytes that are not UTF-8 decode
  // to U+FFFD, so writing anything back — even an untouched line — replaces
  // them permanently. Detected by the round trip rather than by a charset
  // library, and it catches every non-UTF-8 file including most of GBK.
  if (!Buffer.from(decoded, 'utf8').equals(current)) {
    throw new WorkspaceError('file is not UTF-8 and cannot be edited', 415)
  }

  const body = Buffer.from(applyEol(toLf(opts.text), detectEol(current)), 'utf8')

  // Temp file in the SAME directory: `rename` is only atomic within a
  // filesystem, and a temp in the OS directory turns the write into a copy that
  // a crash can leave half-done. The leading dot marks the temporary copy as hidden.
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${tempCounter++}.vbtmp`)
  try {
    await fs.writeFile(tmp, body)
    // `rename` carries the inode's place, not its mode: without this a script
    // that was `chmod +x` comes back non-executable. Windows has no such bit,
    // and `stat.mode` there is not something to write back.
    if (process.platform !== 'win32') await fs.chmod(tmp, stat.mode)
    await fs.rename(tmp, file)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }

  // Read it back rather than describe what was written: the client rebases its
  // draft on this, so it has to be the bytes that are actually there — after the
  // line-ending restoration, which the client cannot predict.
  return readFileText(roots, file)
}
