import fs from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'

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

export function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p)
  return CASE_INSENSITIVE ? resolved.toLowerCase() : resolved
}

export function isInside(child: string, parent: string): boolean {
  const c = normalizeForCompare(child)
  const p = normalizeForCompare(parent)
  if (c === p) return true
  return c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
}

export function realpathOfNearestExisting(target: string): string {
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

export function matchesIfNoneMatch(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false
  const raw = Array.isArray(header) ? header.join(',') : header
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (trimmed === '*') return true
  const target = etag.replace(/^W\//, '')
  return trimmed.split(',').some((candidate) => candidate.trim().replace(/^W\//, '') === target)
}
