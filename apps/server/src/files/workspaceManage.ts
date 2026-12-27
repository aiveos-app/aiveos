import fs from 'node:fs/promises'
import { linkSync, lstatSync, renameSync, unlinkSync, type Stats } from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import type { FileEntry } from '@aiveos/protocol'
import { isInside, realpathOfNearestExisting, resolveDirectory, resolveInside, WorkspaceError } from './pathGuard.js'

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

export function validateNewEntryName(name: string): void {
  const reservedDevice = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i
  if (!validEntryName(name) || (process.platform === 'win32' && reservedDevice.test(name))) {
    throw new WorkspaceError('invalid file name', 400, 'file_name_invalid')
  }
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
