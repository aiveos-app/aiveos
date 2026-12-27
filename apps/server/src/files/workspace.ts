/**
 * Filesystem operations for the runner and explicitly scoped document stores.
 */
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import { existsSync, linkSync, lstatSync, realpathSync, renameSync, unlinkSync, type Dirent, type Stats } from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import type { FileContent, FileEntry } from '@aiveos/protocol'
import { FILE_UPLOAD_PART_NAME } from '@aiveos/protocol/file-upload'
import { applyEol, detectEol, toLf } from './eol.js'
import { matchesIfNoneMatch } from './transfer.js'

export class WorkspaceError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
    /**
     * A machine-readable reason, for the few failures the client must handle
     * differently rather than merely display — today only `file_changed`, whose
     * correct response is to re-read and let the user decide, not to retry.
     *
     * Optional on purpose: unset responses are byte-identical to the ones this
     * route produced before, so adding it changed no existing behaviour.
     */
    readonly code?: string,
  ) {
    super(message)
  }
}

/** Windows and macOS compare paths case-insensitively. */
const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin'
const WORKSPACE_CACHE_TTL_MS = 15_000
const ROOT_REALPATH_CACHE_MAX = 512
const LIST_DIR_STAT_CONCURRENCY = 32

let mountedRootsCache: { expiresAt: number; roots: string[] } | null = null
const rootRealpathCache = new Map<string, { value: string; expiresAt: number }>()

/** Clear cached mounted drive probes and root realpaths (mainly for tests). */
export function clearWorkspaceCache(): void {
  mountedRootsCache = null
  rootRealpathCache.clear()
}

/** Mounted filesystem roots visible to the runner's operating-system account. */
export function mountedFilesystemRoots(): string[] {
  const now = Date.now()
  if (mountedRootsCache && now < mountedRootsCache.expiresAt) {
    return [...mountedRootsCache.roots]
  }
  const roots =
    process.platform !== 'win32'
      ? [path.parse(process.cwd()).root]
      : Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`).filter((drive) =>
          existsSync(drive),
        )
  mountedRootsCache = { expiresAt: now + WORKSPACE_CACHE_TTL_MS, roots }
  return [...roots]
}

function cachedRootRealpath(target: string): string {
  const key = normalizeForCompare(target)
  const now = Date.now()
  const hit = rootRealpathCache.get(key)
  if (hit && now < hit.expiresAt) return hit.value
  const resolved = realpathOfNearestExisting(target)
  if (rootRealpathCache.size >= ROOT_REALPATH_CACHE_MAX) {
    const oldest = rootRealpathCache.keys().next().value
    if (oldest !== undefined) rootRealpathCache.delete(oldest)
  }
  rootRealpathCache.set(key, { value: resolved, expiresAt: now + WORKSPACE_CACHE_TTL_MS })
  return resolved
}

/** Include mounted volumes for authenticated runner access. */
export function workspaceAccessRoots(configured: string[], mountedAccess?: boolean): string[] {
  return mountedAccess ? [...new Set([...configured, ...mountedFilesystemRoots()])] : configured
}

function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p)
  return CASE_INSENSITIVE ? resolved.toLowerCase() : resolved
}

function isInside(child: string, parent: string): boolean {
  const c = normalizeForCompare(child)
  const p = normalizeForCompare(parent)
  if (c === p) return true
  return c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
}

/**
 * Resolve `candidate` (absolute, or relative to `root`) and assert it stays
 * inside one of the allowed roots.
 *
 * Resolves symlinks on the part of the path that exists so a symlink inside a
 * root cannot be used to escape it.
 */
export function resolveInside(roots: string[], candidate: string, root?: string): string {
  if (typeof candidate !== 'string' || candidate.length === 0) {
    throw new WorkspaceError('path is required')
  }
  if (candidate.includes('\0')) {
    throw new WorkspaceError('invalid path')
  }

  const base = root ?? roots[0]
  if (!base) throw new WorkspaceError('no workspace roots configured')

  const absolute = path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(base, candidate)

  // Cheap lexical check first — catches `..` traversal.
  if (!roots.some((r) => isInside(absolute, r))) {
    throw new WorkspaceError('path is outside the allowed workspace roots', 403)
  }

  // Then resolve symlinks. `realpath` needs the path to exist; walk up to the
  // nearest existing ancestor and re-append the rest.
  const real = realpathOfNearestExisting(absolute)
  if (!roots.some((r) => isInside(real, cachedRootRealpath(r)))) {
    throw new WorkspaceError('path escapes the allowed workspace roots via a link', 403)
  }

  return absolute
}

function realpathOfNearestExisting(target: string): string {
  let current = path.resolve(target)
  const trailing: string[] = []
  for (;;) {
    try {
      const real = realpathSync(current)
      return trailing.length ? path.join(real, ...trailing) : real
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return path.resolve(target) // hit the drive root
      trailing.unshift(path.basename(current))
      current = parent
    }
  }
}

// ------------------------------------------------------------------ reading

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

/** Resolve and verify a directory before handing it to Codex or a shell. */
export async function resolveDirectory(roots: string[], candidate: string): Promise<string> {
  const directory = resolveInside(roots, candidate)
  const stat = await fs.stat(directory).catch(() => null)
  if (!stat?.isDirectory()) throw new WorkspaceError('working directory does not exist or is not a directory', 404)
  return directory
}

/** Agent runtimes can report the canonical spelling of a configured workspace root. */
export function resolveNativeDirectory(roots: string[], candidate: string): Promise<string> {
  const aliases = new Set(roots)
  for (const root of roots) {
    try {
      aliases.add(realpathSync.native(root))
    } catch {
      // Keep the configured path available if the volume is currently disconnected.
    }
  }
  return resolveDirectory([...aliases], candidate)
}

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

// ------------------------------------------------------------------ writing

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

// --------------------------------------------------------------------- file management

function validEntryName(name: string): boolean {
  return (
    typeof name === 'string' &&
    Boolean(name.trim()) &&
    name !== '.' &&
    name !== '..' &&
    !/[<>:"/\\|?*]/.test(name) &&
    ![...name].some((character) => character.charCodeAt(0) < 32) &&
    !(process.platform === 'win32' && /[. ]$/.test(name))
  )
}

export async function createWorkspaceEntry(
  roots: string[],
  directory: string,
  name: string,
  type: FileEntry['type'],
): Promise<FileEntry> {
  validateNewEntryName(name)
  const parent = await resolveDirectory(roots, directory)
  const target = resolveInside(roots, path.join(parent, name))
  try {
    if (type === 'directory') await fs.mkdir(target)
    else await fs.writeFile(target, '', { flag: 'wx' })
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'EEXIST' || code === 'EISDIR') throw new WorkspaceError('file name already exists', 409)
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new WorkspaceError('not a directory', 404)
    if (code === 'ENAMETOOLONG') throw new WorkspaceError('invalid file name', 400, 'file_name_invalid')
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      throw new WorkspaceError('directory is not writable', 403, 'file_create_forbidden')
    }
    throw new WorkspaceError('cannot create file or directory', 500)
  }
  return type === 'directory' ? { name, path: target, type } : { name, path: target, type, size: 0 }
}

export function validateNewEntryName(name: string): void {
  const reservedDevice = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i
  if (!validEntryName(name) || (process.platform === 'win32' && reservedDevice.test(name))) {
    throw new WorkspaceError('invalid file name', 400, 'file_name_invalid')
  }
}

function workspaceEntry(roots: string[], candidate: string, type: FileEntry['type']) {
  const file = resolveInside(roots, candidate)
  let stat: Stats | undefined
  try {
    stat = lstatSync(file, { throwIfNoEntry: false })
  } catch {
    // Unreadable entries are handled like missing entries.
  }
  if (!stat || (type === 'directory' ? !stat.isDirectory() : !stat.isFile())) {
    throw new WorkspaceError(type === 'directory' ? 'not a directory' : 'not a regular file', 404)
  }
  if (type === 'directory') {
    const real = realpathOfNearestExisting(file)
    if (roots.some((root) => isInside(root, file) || isInside(realpathOfNearestExisting(root), real))) {
      throw new WorkspaceError('cannot modify a workspace root', 403)
    }
  }
  return { file, stat }
}

export async function renameWorkspaceFile(
  roots: string[],
  candidate: string,
  name: string,
  type: FileEntry['type'] = 'file',
): Promise<FileEntry> {
  const { file: source, stat } = workspaceEntry(roots, candidate, type)
  if (!validEntryName(name)) throw new WorkspaceError('invalid file name')
  const target = resolveInside(roots, path.join(path.dirname(source), name))
  return relocateWorkspaceEntry(source, target, stat, 'rename')
}

export async function moveWorkspaceEntry(
  roots: string[],
  candidate: string,
  directory: string,
  type: FileEntry['type'],
): Promise<FileEntry> {
  const parent = await resolveDirectory(roots, directory)
  const { file: source, stat } = workspaceEntry(roots, candidate, type)
  if (type === 'directory' && isInside(realpathOfNearestExisting(parent), realpathOfNearestExisting(source))) {
    throw new WorkspaceError('cannot move a directory into itself', 400, 'file_move_into_self')
  }
  const target = resolveInside(roots, path.join(parent, path.basename(source)))
  return relocateWorkspaceEntry(source, target, stat, 'move')
}

function relocateWorkspaceEntry(source: string, target: string, stat: Stats, operation: 'rename' | 'move'): FileEntry {
  const type = stat.isDirectory() ? 'directory' : 'file'
  if (source !== target) {
    // Keep the filesystem changes together across concurrent Runner requests.
    try {
      if (type === 'directory') {
        if (lstatSync(target, { throwIfNoEntry: false })) throw new WorkspaceError('file name already exists', 409)
        renameSync(source, target)
      } else {
        // Linking reserves the destination without replacing a file there.
        linkSync(source, target)
        try {
          unlinkSync(source)
        } catch (error) {
          try {
            unlinkSync(target)
          } catch {
            // The source is still present if the destination cannot be removed.
          }
          throw error
        }
      }
    } catch (error) {
      if (error instanceof WorkspaceError) throw error
      const { code } = error as NodeJS.ErrnoException
      if (code === 'EEXIST' || code === 'ENOTEMPTY') throw new WorkspaceError('file name already exists', 409)
      if (code === 'EXDEV' && operation === 'move') {
        throw new WorkspaceError('cannot move across filesystem volumes', 400, 'file_move_cross_volume')
      }
      throw new WorkspaceError(`cannot ${operation} ${type}`, 400)
    }
  }
  const name = path.basename(target)
  return type === 'directory' ? { name, path: target, type } : { name, path: target, type, size: stat.size }
}

export async function deleteWorkspaceFile(
  roots: string[],
  candidate: string,
  type: FileEntry['type'] = 'file',
): Promise<void> {
  const { file } = workspaceEntry(roots, candidate, type)
  try {
    if (type === 'directory') await fs.rm(file, { recursive: true })
    else await fs.unlink(file)
  } catch {
    throw new WorkspaceError(type === 'directory' ? 'cannot delete directory' : 'cannot delete file', 400)
  }
}

// --------------------------------------------------------------------- git

function git(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout: 30_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) reject(new WorkspaceError(stderr?.toString().trim() || err.message, 500))
        else resolve(stdout.toString())
      },
    )
  })
}

/** Working-tree diff for a directory or file, staged and unstaged. */
export async function gitDiff(roots: string[], root: string, filePath?: string): Promise<string> {
  const base = resolveInside(roots, root)
  const target = filePath ? resolveInside(roots, filePath, base) : base
  // Discover Git from the selected path, including repositories nested inside
  // a workspace and files that have since been deleted.
  let cwd = target
  while (!(await fs.stat(cwd).catch(() => null))?.isDirectory()) {
    const parent = path.dirname(cwd)
    if (parent === cwd) throw new WorkspaceError('directory does not exist', 404)
    cwd = resolveInside(roots, parent)
  }

  let inside: string
  try {
    inside = await git(['rev-parse', '--is-inside-work-tree'], cwd)
  } catch (error) {
    if (!(error instanceof WorkspaceError) || !error.message.includes('not a git repository')) throw error
    inside = 'false'
  }
  if (inside.trim() !== 'true') throw new WorkspaceError('当前路径不在 Git 工作树中。', 400, 'not_git_repository')

  const scope = path.relative(cwd, target).split(path.sep).join('/') || '.'
  const args = ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv']
  try {
    await git(['rev-parse', '--verify', 'HEAD'], cwd)
  } catch {
    // A newly initialized repository has no HEAD, but may have staged changes.
    const staged = await git([...args, '--cached', '--', scope], cwd)
    const unstaged = await git([...args, '--', scope], cwd)
    return staged + unstaged
  }
  return git([...args, 'HEAD', '--', scope], cwd)
}
