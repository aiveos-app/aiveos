import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  GitBranchesResponse,
  GitCommitResult,
  GitFileStatus,
  GitStatusResponse,
  GitWorktree,
  GitWorktreesResponse,
} from '@aiveos/protocol'
import { resolveInside, WorkspaceError } from './workspace.js'

const MAX_GIT_BUFFER = 4 * 1024 * 1024
const MAX_UNTRACKED_DIFF_BYTES = 256 * 1024
const MAX_UNTRACKED_TOTAL_BYTES = 512 * 1024
const GIT_TIMEOUT_MS = 30_000
const GIT_PUSH_TIMEOUT_MS = 60_000
const MAX_CONCURRENT_GIT_PER_REPO = 6

const repoSemaphores = new Map<string, { active: number; queue: Array<() => void> }>()

function repoSemaphoreKey(cwd: string): string {
  const resolved = path.resolve(cwd)
  return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved
}

async function withRepoSlot<T>(cwd: string, fn: () => Promise<T>): Promise<T> {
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

function execGit(args: string[], cwd: string, timeout = GIT_TIMEOUT_MS): Promise<string> {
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

function parseBranchHeader(header: string): {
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

async function stagedRevision(repo: string) {
  const raw = await execGit(['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', '-z'], repo)
  return createHash('sha256').update(raw).digest('hex')
}

async function gitStatusForRepo(repoRoot: string): Promise<GitStatusResponse> {
  const raw = await execGit(['status', '--porcelain=v1', '-b', '-uall', '-z'], repoRoot)
  const records = raw.split('\0')
  let branch: string | null = null
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  const files: GitFileStatus[] = []

  for (let i = 0; i < records.length; i++) {
    const rec = records[i]
    if (!rec) continue
    if (rec.startsWith('## ')) {
      const parsed = parseBranchHeader(rec)
      branch = parsed.branch
      upstream = parsed.upstream
      ahead = parsed.ahead
      behind = parsed.behind
      continue
    }
    if (rec.length < 4) continue
    const index = rec[0]
    const working = rec[1]
    const relPath = rec.slice(3)
    let origPath: string | undefined
    if (index === 'R' || index === 'C' || working === 'R' || working === 'C') {
      origPath = records[++i] || undefined
    }
    const untracked = index === '?' && working === '?'
    const staged = !untracked && index !== ' ' && index !== '?'
    const unstaged = !untracked && working !== ' ' && working !== '?'
    files.push({
      path: relPath,
      ...(origPath ? { origPath } : {}),
      fullPath: path.join(repoRoot, relPath),
      index,
      working,
      untracked,
      staged,
      unstaged,
    })
  }

  const revision = files.some((f) => f.staged) ? await stagedRevision(repoRoot) : undefined
  return { isRepo: true, repoRoot, branch, upstream, ahead, behind, files, stagedRevision: revision }
}

export async function gitStatus(roots: string[], root: string): Promise<GitStatusResponse> {
  let repoRoot: string
  try {
    repoRoot = await resolveRepoRoot(roots, root)
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === 'not_git_repository') {
      return { isRepo: false, repoRoot: '', branch: null, upstream: null, ahead: 0, behind: 0, files: [] }
    }
    throw error
  }
  return gitStatusForRepo(repoRoot)
}

async function syntheticUntrackedDiff(repoRoot: string, relPath: string, budget: number): Promise<string> {
  const fullPath = path.join(repoRoot, relPath)
  const stat = await fs.lstat(fullPath).catch(() => null)
  if (!stat || !stat.isFile()) return ''
  if (stat.size > MAX_UNTRACKED_DIFF_BYTES || stat.size > budget) {
    return [
      `diff --git a/${relPath} b/${relPath}`,
      'new file mode 100644',
      `--- /dev/null`,
      `+++ b/${relPath}`,
      `@@ -0,0 +1,1 @@`,
      `+(文件过大或已超出预览预算: ${stat.size} 字节)`,
      '',
    ].join('\n')
  }
  const buf = await fs.readFile(fullPath).catch(() => null)
  if (!buf) return ''
  const sample = buf.subarray(0, Math.min(buf.length, 8192))
  if (sample.includes(0)) {
    return [
      `diff --git a/${relPath} b/${relPath}`,
      'new file mode 100644',
      `Binary files /dev/null and b/${relPath} differ`,
      '',
    ].join('\n')
  }
  const text = buf.toString('utf8')
  const lines = text.length === 0 ? [] : text.replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
  ]
  return [...header, ...lines.map((l) => `+${l}`), ''].join('\n')
}

type DiffOptions = { path?: string; staged?: boolean; includeUntracked?: boolean }

export async function gitFileDiff(roots: string[], root: string, opts: DiffOptions = {}) {
  return (await gitDiffSnapshot(roots, root, opts)).diff
}

async function gitDiffSnapshotForRepo(roots: string[], repoRoot: string, root: string, opts: DiffOptions = {}) {
  const base = resolveInside(roots, root)
  const target = opts.path ? resolveInside(roots, opts.path, base) : base
  const scope = path.relative(repoRoot, target).split(path.sep).join('/') || '.'
  if (scope === '..' || scope.startsWith('../') || path.isAbsolute(scope))
    throw new WorkspaceError('所选路径不属于当前仓库。', 403)
  const args = [
    '-c',
    'core.quotePath=false',
    '--literal-pathspecs',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
  ]

  if (opts.staged === true) {
    return { repoRoot, diff: await execGit([...args, '--cached', '--', scope], repoRoot) }
  }

  let hasHead = true
  try {
    await execGit(['rev-parse', '--verify', 'HEAD'], repoRoot)
  } catch {
    hasHead = false
  }

  let diffText = ''
  if (opts.staged === false) {
    diffText = await execGit([...args, '--', scope], repoRoot)
  } else if (hasHead) {
    diffText = await execGit([...args, 'HEAD', '--', scope], repoRoot)
  } else {
    const staged = await execGit([...args, '--cached', '--', scope], repoRoot)
    const unstaged = await execGit([...args, '--', scope], repoRoot)
    diffText = staged + unstaged
  }

  if (opts.includeUntracked !== false) {
    const untrackedRaw = await execGit(
      ['--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', scope],
      repoRoot,
    )
    const untrackedPaths = untrackedRaw.split('\0').filter(Boolean)
    let remaining = MAX_UNTRACKED_TOTAL_BYTES
    const extra: string[] = []
    for (const rel of untrackedPaths) {
      if (remaining <= 0) break
      const chunk = await syntheticUntrackedDiff(repoRoot, rel, remaining)
      if (chunk) {
        extra.push(chunk)
        remaining -= Buffer.byteLength(chunk)
      }
    }
    if (extra.length > 0) {
      diffText = diffText ? `${diffText.replace(/\n*$/, '\n')}${extra.join('')}` : extra.join('')
    }
  }

  return { repoRoot, diff: diffText }
}

export async function gitDiffSnapshot(roots: string[], root: string, opts: DiffOptions = {}) {
  const repoRoot = await resolveRepoRoot(roots, root)
  return gitDiffSnapshotForRepo(roots, repoRoot, root, opts)
}

function normalizeRepoRelPaths(roots: string[], repoRoot: string, paths: string[]): string[] {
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

export async function gitStage(roots: string[], root: string, paths?: string[], all?: boolean): Promise<void> {
  const repoRoot = await resolveRepoRoot(roots, root)
  if (!all && !paths?.length) throw new WorkspaceError('请选择要暂存的文件', 400)
  if (all || !paths?.length) {
    await execGit(['add', '--all'], repoRoot)
    return
  }
  const rels = normalizeRepoRelPaths(roots, repoRoot, paths)
  await execGit(['--literal-pathspecs', 'add', '--', ...rels], repoRoot)
}

export async function gitUnstage(roots: string[], root: string, paths?: string[], all?: boolean): Promise<void> {
  const repoRoot = await resolveRepoRoot(roots, root)
  let hasHead = true
  try {
    await execGit(['rev-parse', '--verify', 'HEAD'], repoRoot)
  } catch {
    hasHead = false
  }
  if (!all && !paths?.length) throw new WorkspaceError('请选择要取消暂存的文件', 400)
  const rels = all || !paths?.length ? [] : normalizeRepoRelPaths(roots, repoRoot, paths)
  if (!hasHead) {
    if (rels.length) await execGit(['--literal-pathspecs', 'rm', '--cached', '--', ...rels], repoRoot)
    else await execGit(['rm', '-r', '--cached', '.'], repoRoot)
    return
  }
  if (rels.length) await execGit(['--literal-pathspecs', 'reset', 'HEAD', '--', ...rels], repoRoot)
  else await execGit(['reset', 'HEAD'], repoRoot)
}

export async function gitDiscard(roots: string[], root: string, paths: string[]): Promise<void> {
  if (!paths.length) throw new WorkspaceError('paths is required', 400)
  const repoRoot = await resolveRepoRoot(roots, root)
  const rels = normalizeRepoRelPaths(roots, repoRoot, paths)
  const status = await gitStatusForRepo(repoRoot)
  const entries = new Map(status.files.map((file) => [file.path, file]))
  const tracked: string[] = []
  const untracked: string[] = []
  for (const rel of rels) {
    const entry = entries.get(rel)
    if (entry?.untracked) untracked.push(rel)
    else if (entry?.unstaged) tracked.push(rel)
    else throw new WorkspaceError('文件状态已变化，请刷新后重试。', 409)
  }
  if (tracked.length) {
    await execGit(['--literal-pathspecs', 'checkout', '--', ...tracked], repoRoot)
  }
  for (const rel of untracked) {
    const full = resolveInside(roots, path.join(repoRoot, rel), repoRoot)
    // Never remove directories or nested worktrees when discarding a file.
    if (!(await fs.lstat(full)).isFile()) throw new WorkspaceError('仅支持删除未跟踪的普通文件。', 400)
    await fs.unlink(full)
  }
}

export async function gitCommit(
  roots: string[],
  root: string,
  message: string,
  expectedRevision?: string,
): Promise<GitCommitResult> {
  const trimmed = message.trim()
  if (!trimmed) throw new WorkspaceError('提交信息不能为空。', 400)
  const repoRoot = await resolveRepoRoot(roots, root)
  if (expectedRevision !== undefined && expectedRevision !== (await stagedRevision(repoRoot)))
    throw new WorkspaceError('暂存区已变化，请刷新后再次核对。', 409)
  const output = await execGit(['commit', '-m', trimmed], repoRoot)
  const hash = (await execGit(['rev-parse', '--short', 'HEAD'], repoRoot)).trim()
  const summary =
    output
      .split(/\r?\n/)
      .find((line) => line.trim())
      ?.trim() || trimmed
  return { hash, summary }
}

export async function gitPush(roots: string[], root: string): Promise<{ ok: true; output: string }> {
  const repoRoot = await resolveRepoRoot(roots, root)
  const output = await execGit(['push'], repoRoot, GIT_PUSH_TIMEOUT_MS)
  return { ok: true, output: output.trim() || '推送成功' }
}

const BRANCH_NAME_RE = /^(?!-)(?!.*\.\.)(?!.*[~^:?*[\]\\@{])[^\s/]+(?:\/[^\s/]+)*$/

async function gitBranchesForRepo(repoRoot: string): Promise<GitBranchesResponse> {
  const raw = await execGit(['branch', '--format=%(HEAD)\t%(refname:short)'], repoRoot)
  let current: string | null = null
  const branches: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    const [head, name] = line.split('\t')
    if (!name) continue
    branches.push(name)
    if (head === '*') current = name
  }
  return { current, branches }
}

export async function gitBranches(roots: string[], root: string): Promise<GitBranchesResponse> {
  const repoRoot = await resolveRepoRoot(roots, root)
  return gitBranchesForRepo(repoRoot)
}

export async function gitCheckout(roots: string[], root: string, branch: string, create?: boolean): Promise<void> {
  const name = branch.trim()
  if (!name || !BRANCH_NAME_RE.test(name)) throw new WorkspaceError('无效的分支名称。', 400)
  const repoRoot = await resolveRepoRoot(roots, root)
  await execGit(create ? ['checkout', '-b', name] : ['checkout', name], repoRoot)
}

async function gitWorktreesForRepo(repoRoot: string): Promise<GitWorktreesResponse> {
  const raw = await execGit(['worktree', 'list', '--porcelain'], repoRoot)
  const worktrees: GitWorktree[] = []
  let current: Partial<GitWorktree> | null = null

  const flush = () => {
    if (current?.path) {
      worktrees.push({
        path: current.path,
        head: current.head ?? '',
        branch: current.branch ?? null,
        detached: Boolean(current.detached),
        bare: Boolean(current.bare),
        main: worktrees.length === 0,
      })
    }
    current = null
  }

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) {
      flush()
      continue
    }
    if (line.startsWith('worktree ')) {
      flush()
      current = { path: line.slice('worktree '.length).trim() }
    } else if (current) {
      if (line.startsWith('HEAD ')) current.head = line.slice('HEAD '.length).trim()
      else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim()
        current.branch = ref.replace(/^refs\/heads\//, '')
      } else if (line === 'detached') current.detached = true
      else if (line === 'bare') current.bare = true
    }
  }
  flush()

  return { repoRoot, worktrees }
}

export async function gitWorktrees(roots: string[], root: string): Promise<GitWorktreesResponse> {
  const repoRoot = await resolveRepoRoot(roots, root)
  return gitWorktreesForRepo(repoRoot)
}

/** Apply only a hunk regenerated from the current working tree, never a client-supplied patch. */
export async function gitStageHunk(roots: string[], root: string, file: string, expected: string) {
  const repo = await resolveRepoRoot(roots, root)
  const [rel] = normalizeRepoRelPaths(roots, repo, [file])
  const { diff } = await gitDiffSnapshotForRepo(roots, repo, repo, {
    path: rel,
    staged: false,
    includeUntracked: false,
  })
  const [header, ...hunks] = diff.split(/(?=^@@ -)/m)
  const matches = hunks.filter((hunk) => hunk.replace(/\r\n/g, '\n') === expected.replace(/\r\n/g, '\n'))
  if (
    matches.length !== 1 ||
    !/^--- a\//m.test(header) ||
    !/^\+\+\+ b\//m.test(header) ||
    /^diff --git /m.test(expected) ||
    /^old mode /m.test(header)
  )
    throw new WorkspaceError('改动已变化或不支持分块暂存，请刷新后重试。', 409)
  await withRepoSlot(
    repo,
    () =>
      new Promise<void>((resolve, reject) => {
        const child = execFile(
          'git',
          ['apply', '--cached', '--whitespace=nowarn', '-'],
          { cwd: repo, windowsHide: true, timeout: GIT_TIMEOUT_MS },
          (err) => {
            if (err) reject(new WorkspaceError('暂存区已变化，请刷新后重试。', 409))
            else resolve()
          },
        )
        child.stdin?.on('error', () => {})
        child.stdin?.end(header + matches[0])
      }),
  )
}

export async function gitWorktreeTarget(roots: string[], root: string, branchName: string, customPath?: string) {
  const branch = branchName.trim()
  if (!branch || !BRANCH_NAME_RE.test(branch)) throw new WorkspaceError('无效的分支名称。', 400)
  const repoRoot = await resolveRepoRoot(roots, root)
  const slug = branch.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'wt'
  const candidate = customPath?.trim() || path.join(path.dirname(repoRoot), `${path.basename(repoRoot)}-${slug}`)
  let targetPath: string
  try {
    targetPath = resolveInside(roots, candidate, path.dirname(repoRoot))
  } catch (err) {
    if (err instanceof WorkspaceError && err.status === 403)
      throw new WorkspaceError('目标目录超出授权范围，请指定工作区内尚不存在的目录。', 403)
    throw err
  }
  if (
    await fs.lstat(targetPath).catch((err) => {
      if (err.code === 'ENOENT') return null
      throw new WorkspaceError('无法检查目标工作树目录，请检查文件权限。', 403)
    })
  )
    throw new WorkspaceError('目标工作树目录已存在，请选择新目录。', 409)
  return { repoRoot, targetPath }
}

export async function gitCreateWorktree(
  roots: string[],
  root: string,
  opts: { branch: string; path?: string; baseBranch?: string; createBranch?: boolean },
): Promise<GitWorktree> {
  const branch = opts.branch.trim()
  const { repoRoot, targetPath } = await gitWorktreeTarget(roots, root, branch, opts.path)
  const baseBranch = opts.baseBranch?.trim()
  if (baseBranch && !BRANCH_NAME_RE.test(baseBranch)) throw new WorkspaceError('无效的基准分支名称。', 400)

  const branches = await gitBranchesForRepo(repoRoot)
  const shouldCreate = opts.createBranch ?? !branches.branches.includes(branch)
  const args = ['worktree', 'add']
  if (shouldCreate) {
    args.push('-b', branch, targetPath)
    if (baseBranch) args.push(baseBranch)
  } else {
    args.push(targetPath, branch)
  }
  await execGit(args, repoRoot)
  const listed = await gitWorktreesForRepo(repoRoot)
  const normalizedTarget = path.resolve(targetPath).toLowerCase()
  const found = listed.worktrees.find((w) => path.resolve(w.path).toLowerCase() === normalizedTarget)
  return (
    found ?? {
      path: targetPath,
      head: '',
      branch,
      detached: false,
      bare: false,
      main: false,
    }
  )
}

export async function gitRemoveWorktree(
  roots: string[],
  root: string,
  worktreePath: string,
  force?: boolean,
): Promise<void> {
  const repoRoot = await resolveRepoRoot(roots, root)
  const targetPath = resolveInside(roots, worktreePath)
  const listed = await gitWorktreesForRepo(repoRoot)
  const mainWt = listed.worktrees.find((w) => w.main)
  if (mainWt && path.resolve(mainWt.path).toLowerCase() === path.resolve(targetPath).toLowerCase()) {
    throw new WorkspaceError('不能删除主工作树。', 400)
  }
  const args = ['worktree', 'remove']
  if (force) args.push('--force')
  args.push(targetPath)
  await execGit(args, repoRoot)
}
