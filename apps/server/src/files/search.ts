import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { FileFindEntry, FileFindResponse, FileSearchMatch, FileSearchResponse } from '@aiveos/protocol'
import { resolveInside, WorkspaceError } from './workspace.js'

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'vendor',
])

const MAX_WALK_FILES = 15_000
const MAX_SEARCH_FILES = 5_000
const MAX_SEARCH_FILE_BYTES = 512 * 1024
const SEARCH_BATCH_SIZE = 16

function tryGitListFiles(cwd: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      { cwd, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', timeout: 8_000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null)
        const list = stdout.split('\0').filter(Boolean)
        resolve(list)
      },
    )
  })
}

async function walkFiles(base: string, maxFiles: number): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = []
  let truncated = false
  const queue: string[] = ['']

  while (queue.length > 0 && files.length < maxFiles) {
    const relDir = queue.shift()!
    const absDir = relDir ? path.join(base, relDir) : base
    const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => null)
    if (!entries) continue
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue
        queue.push(rel)
      } else if (entry.isFile()) {
        files.push(rel)
        if (files.length >= maxFiles) {
          truncated = true
          break
        }
      }
    }
  }
  return { files, truncated }
}

async function listWorkspaceRelativeFiles(
  base: string,
  maxFiles: number,
): Promise<{ files: string[]; truncated: boolean }> {
  const gitFiles = await tryGitListFiles(base)
  if (gitFiles !== null) {
    const truncated = gitFiles.length > maxFiles
    return { files: truncated ? gitFiles.slice(0, maxFiles) : gitFiles, truncated }
  }
  return walkFiles(base, maxFiles)
}

function scoreMatch(relativePath: string, needleLower: string): number {
  if (!needleLower) return 1
  const lower = relativePath.toLowerCase()
  const baseName = path.posix.basename(lower)
  if (baseName === needleLower) return 100
  if (baseName.startsWith(needleLower)) return 80
  if (baseName.includes(needleLower)) return 60
  if (lower.includes(needleLower)) return 40
  // Fuzzy subsequence match on relative path
  let qi = 0
  for (let i = 0; i < lower.length && qi < needleLower.length; i++) {
    if (lower[i] === needleLower[qi]) qi++
  }
  return qi === needleLower.length ? 20 : 0
}

export async function findWorkspaceFiles(
  roots: string[],
  root: string,
  query: string,
  limit = 50,
): Promise<FileFindResponse> {
  const base = resolveInside(roots, root)
  const stat = await fs.stat(base).catch(() => null)
  if (!stat?.isDirectory()) throw new WorkspaceError('directory does not exist', 404)

  const cappedLimit = Math.max(1, Math.min(200, Math.floor(limit) || 50))
  const needle = query.trim().toLowerCase()
  const { files, truncated: walkTruncated } = await listWorkspaceRelativeFiles(base, MAX_WALK_FILES)

  const scored: { rel: string; score: number }[] = []
  for (const rel of files) {
    const score = scoreMatch(rel, needle)
    if (score > 0) scored.push({ rel, score })
  }

  scored.sort((a, b) => b.score - a.score || a.rel.length - b.rel.length || a.rel.localeCompare(b.rel))
  const truncated = walkTruncated || scored.length > cappedLimit
  const data: FileFindEntry[] = scored.slice(0, cappedLimit).map(({ rel }) => ({
    path: path.join(base, rel),
    relativePath: rel,
    name: path.posix.basename(rel),
  }))

  return { root: base, data, truncated }
}

export async function searchWorkspaceContent(
  roots: string[],
  root: string,
  opts: { query: string; caseSensitive?: boolean; regex?: boolean; limit?: number },
): Promise<FileSearchResponse> {
  const query = opts.query
  if (!query || !query.trim()) throw new WorkspaceError('search query is required', 400)
  const base = resolveInside(roots, root)
  const stat = await fs.stat(base).catch(() => null)
  if (!stat?.isDirectory()) throw new WorkspaceError('directory does not exist', 404)

  const limit = Math.max(1, Math.min(500, Math.floor(opts.limit ?? 100) || 100))
  let matcher: RegExp | null = null
  const needle = opts.caseSensitive ? query : query.toLowerCase()
  if (opts.regex) {
    try {
      matcher = new RegExp(query, opts.caseSensitive ? '' : 'i')
    } catch {
      throw new WorkspaceError('无效的正则表达式。', 400)
    }
  }

  const { files, truncated: walkTruncated } = await listWorkspaceRelativeFiles(base, MAX_SEARCH_FILES)
  const matches: FileSearchMatch[] = []
  let truncated = walkTruncated

  for (let i = 0; i < files.length && matches.length < limit; i += SEARCH_BATCH_SIZE) {
    const batch = files.slice(i, i + SEARCH_BATCH_SIZE)
    const batchResults = await Promise.all(
      batch.map(async (rel) => {
        const fullPath = path.join(base, rel)
        const fileStat = await fs.stat(fullPath).catch(() => null)
        if (!fileStat || !fileStat.isFile() || fileStat.size === 0 || fileStat.size > MAX_SEARCH_FILE_BYTES) {
          return [] as FileSearchMatch[]
        }
        const buf = await fs.readFile(fullPath).catch(() => null)
        if (!buf) return [] as FileSearchMatch[]
        const sample = buf.subarray(0, Math.min(buf.length, 8192))
        if (sample.includes(0)) return [] as FileSearchMatch[]

        const text = buf.toString('utf8')
        const lines = text.split(/\r?\n/)
        const found: FileSearchMatch[] = []
        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          const line = lines[lineIdx]
          let col = -1
          if (matcher) {
            const m = matcher.exec(line)
            if (m) col = m.index
          } else {
            col = (opts.caseSensitive ? line : line.toLowerCase()).indexOf(needle)
          }
          if (col !== -1) {
            found.push({
              path: fullPath,
              relativePath: rel,
              line: lineIdx + 1,
              column: col + 1,
              text: line.length > 300 ? `${line.slice(0, 300)}…` : line,
            })
            if (found.length >= 25) break
          }
        }
        return found
      }),
    )

    for (const fileMatches of batchResults) {
      for (const m of fileMatches) {
        if (matches.length >= limit) {
          truncated = true
          break
        }
        matches.push(m)
      }
      if (matches.length >= limit) break
    }
  }

  return { root: base, data: matches, truncated }
}
