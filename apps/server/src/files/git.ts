import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { GitCommitResult, GitFileStatus, GitStatusResponse } from '@aiveos/protocol'
import {
  execGit,
  GIT_PUSH_TIMEOUT_MS,
  GIT_TIMEOUT_MS,
  normalizeRepoRelPaths,
  parseBranchHeader,
  resolveRepoRoot,
  stagedRevision,
  withRepoSlot,
} from './gitExec.js'
import { resolveInside, WorkspaceError } from './pathGuard.js'

export { resolveRepoRoot } from './gitExec.js'
export {
  gitBranches,
  gitCheckout,
  gitCreateWorktree,
  gitRemoveWorktree,
  gitWorktrees,
  gitWorktreeTarget,
} from './gitWorktrees.js'

const MAX_UNTRACKED_DIFF_BYTES = 256 * 1024
const MAX_UNTRACKED_TOTAL_BYTES = 512 * 1024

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

export async function gitFetch(roots: string[], root: string): Promise<{ ok: true; output: string }> {
  const repoRoot = await resolveRepoRoot(roots, root)
  const output = await execGit(['fetch', '--all', '--prune'], repoRoot, GIT_PUSH_TIMEOUT_MS)
  return { ok: true, output: output.trim() || '获取远端更新成功' }
}

export async function gitPull(roots: string[], root: string): Promise<{ ok: true; output: string }> {
  const repoRoot = await resolveRepoRoot(roots, root)
  const output = await execGit(['pull'], repoRoot, GIT_PUSH_TIMEOUT_MS)
  return { ok: true, output: output.trim() || '拉取成功' }
}

export async function gitPush(roots: string[], root: string): Promise<{ ok: true; output: string }> {
  const repoRoot = await resolveRepoRoot(roots, root)
  const output = await execGit(['push'], repoRoot, GIT_PUSH_TIMEOUT_MS)
  return { ok: true, output: output.trim() || '推送成功' }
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
