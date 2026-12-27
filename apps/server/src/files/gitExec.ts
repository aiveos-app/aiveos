import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { resolveInside, WorkspaceError } from './pathGuard.js'

export const MAX_GIT_BUFFER = 4 * 1024 * 1024
export const GIT_TIMEOUT_MS = 30_000
export const GIT_PUSH_TIMEOUT_MS = 60_000
export const BRANCH_NAME_RE = /^(?!-)(?!.*\.\.)(?!.*[~^:?*[\]\\@{])[^\s/]+(?:\/[^\s/]+)*$/

const MAX_CONCURRENT_GIT_PER_REPO = 6
const repoSemaphores = new Map<string, { active: number; queue: Array<() => void> }>()

function repoSemaphoreKey(cwd: string): string {
  const resolved = path.resolve(cwd)
  return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved
}

export async function withRepoSlot<T>(cwd: string, fn: () => Promise<T>): Promise<T> {
  const key = repoSemaphoreKey(cwd)
  let slot = repoSemaphores.get(key)
  if (!slot) {
    slot = { active: 0, queue: [] }
    repoSemaphores.set(key, slot)
  }
  if (slot.active >= MAX_CONCURRENT_GIT_PER_REPO) {
    await new Promise<void>((resolve) => slot.queue.push(resolve))
  }
  slot.active++
  try {
    return await fn()
  } finally {
    slot.active--
    const next = slot.queue.shift()
    if (next) {
      next()
    } else if (slot.active === 0) {
      repoSemaphores.delete(key)
    }
  }
}

export function execGit(args: string[], cwd: string, timeout = GIT_TIMEOUT_MS): Promise<string> {
  return withRepoSlot(
    cwd,
    () =>
      new Promise((resolve, reject) => {
        execFile(
          'git',
          args,
          { cwd, maxBuffer: MAX_GIT_BUFFER, encoding: 'utf8', timeout, windowsHide: true },
          (err, stdout, stderr) => {
            if (!err) return resolve(stdout)
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
              return reject(new WorkspaceError('git is not installed on this machine', 501))
            }
            const message = (stderr || err.message || 'git command failed').trim()
            reject(new WorkspaceError(message, 400))
          },
        )
      }),
  )
}

async function resolveDirectoryForGit(roots: string[], root: string): Promise<string> {
  const target = resolveInside(roots, root)
  let cwd = target
  while (!(await fs.stat(cwd).catch(() => null))?.isDirectory()) {
    const parent = path.dirname(cwd)
    if (parent === cwd) throw new WorkspaceError('directory does not exist', 404)
    cwd = resolveInside(roots, parent)
  }
  return cwd
}

export async function resolveRepoRoot(roots: string[], root: string): Promise<string> {
  const cwd = await resolveDirectoryForGit(roots, root)
  try {
    // Combine both checks into a single git spawn, deriving repoRoot from the
    // already-validated `cwd` via `--show-prefix` so Windows 8.3 short paths
    // and macOS /var -> /private/var symlinks keep the exact prefix of `roots`.
    const raw = await execGit(['rev-parse', '--is-inside-work-tree', '--show-prefix'], cwd)
    const lines = raw.split(/\r?\n/)
    const inside = (lines[0] ?? '').trim()
    if (inside !== 'true') throw new WorkspaceError('当前路径不在 Git 工作树中。', 400, 'not_git_repository')
    const prefix = (lines[1] ?? '').trim().replace(/\/+$/, '')
    let candidate = cwd
    if (prefix) {
      const depth = prefix.split('/').filter(Boolean).length
      for (let i = 0; i < depth; i++) candidate = path.dirname(candidate)
    }
    return resolveInside(roots, candidate)
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === 'not_git_repository') throw error
    if (error instanceof WorkspaceError && /not a git repository/i.test(error.message)) {
      throw new WorkspaceError('当前路径不在 Git 工作树中。', 400, 'not_git_repository')
    }
    throw error
  }
}

export function normalizeRepoRelPaths(roots: string[], repoRoot: string, paths: string[]): string[] {
  const out: string[] = []
  for (const p of paths) {
    const abs = resolveInside(roots, p, repoRoot)
    const rel = path.relative(repoRoot, abs).split(path.sep).join('/')
    if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel))
      throw new WorkspaceError('path is outside repository', 403)
    out.push(rel)
  }
  return out
}

export async function stagedRevision(repo: string): Promise<string> {
  const raw = await execGit(['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', '-z'], repo)
  return createHash('sha256').update(raw).digest('hex')
}

export function parseBranchHeader(header: string): {
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
} {
  // Format: "## main...origin/main [ahead 1, behind 2]" or "## No commits yet on main" or "## HEAD (no branch)"
  const rest = header.replace(/^##\s*/, '').trim()
  if (rest.startsWith('No commits yet on ')) {
    return { branch: rest.slice('No commits yet on '.length).trim() || null, upstream: null, ahead: 0, behind: 0 }
  }
  if (rest.startsWith('HEAD (no branch)')) {
    return { branch: null, upstream: null, ahead: 0, behind: 0 }
  }
  let ahead = 0
  let behind = 0
  let branchPart = rest
  const bracketIdx = rest.lastIndexOf(' [')
  if (bracketIdx !== -1 && rest.endsWith(']')) {
    const meta = rest.slice(bracketIdx + 2, -1)
    branchPart = rest.slice(0, bracketIdx)
    const aheadMatch = meta.match(/ahead (\d+)/)
    const behindMatch = meta.match(/behind (\d+)/)
    if (aheadMatch) ahead = Number(aheadMatch[1])
    if (behindMatch) behind = Number(behindMatch[1])
  }
  const dotsIdx = branchPart.indexOf('...')
  if (dotsIdx !== -1) {
    return {
      branch: branchPart.slice(0, dotsIdx) || null,
      upstream: branchPart.slice(dotsIdx + 3) || null,
      ahead,
      behind,
    }
  }
  return { branch: branchPart || null, upstream: null, ahead, behind }
}
