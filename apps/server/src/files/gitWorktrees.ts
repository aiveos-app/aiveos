import fs from 'node:fs/promises'
import path from 'node:path'
import type { GitBranchesResponse, GitWorktree, GitWorktreesResponse } from '@aiveos/protocol'
import { BRANCH_NAME_RE, execGit, resolveRepoRoot } from './gitExec.js'
import { resolveInside, WorkspaceError } from './pathGuard.js'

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
