import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  gitBranches,
  gitCheckout,
  gitCommit,
  gitCreateWorktree,
  gitDiscard,
  gitFileDiff,
  gitRemoveWorktree,
  gitStage,
  gitStatus,
  gitUnstage,
  gitWorktrees,
} from './git.js'

const tempDirs: string[] = []

async function makeTempGitRepo(): Promise<{ parent: string; repo: string }> {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'aiveos-git-test-'))
  tempDirs.push(parent)
  const repo = path.join(parent, 'repo')
  await fs.mkdir(repo)
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, windowsHide: true })
  execFileSync('git', ['config', 'user.email', 'test@aiveos.local'], { cwd: repo, windowsHide: true })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo, windowsHide: true })
  await fs.writeFile(path.join(repo, 'README.md'), 'hello\n', 'utf8')
  execFileSync('git', ['add', 'README.md'], { cwd: repo, windowsHide: true })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, windowsHide: true })
  return { parent, repo }
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('git workspace operations', () => {
  it('reports status, includes untracked files in diff, stages, unstages, discards, and commits', async () => {
    const { parent, repo } = await makeTempGitRepo()
    const roots = [parent]

    await fs.writeFile(path.join(repo, 'README.md'), 'hello world\n', 'utf8')
    await fs.writeFile(path.join(repo, 'new.txt'), 'line 1\nline 2\n', 'utf8')

    const status = await gitStatus(roots, repo)
    expect(status.isRepo).toBe(true)
    expect(status.branch).toBe('main')
    expect(status.files.find((f) => f.path === 'README.md')?.unstaged).toBe(true)
    expect(status.files.find((f) => f.path === 'new.txt')?.untracked).toBe(true)

    const diff = await gitFileDiff(roots, repo)
    expect(diff).toContain('hello world')
    expect(diff).toContain('new file mode 100644')
    expect(diff).toContain('+line 1')

    await gitStage(roots, repo, ['README.md'])
    let afterStage = await gitStatus(roots, repo)
    expect(afterStage.files.find((f) => f.path === 'README.md')?.staged).toBe(true)

    await gitUnstage(roots, repo, ['README.md'])
    afterStage = await gitStatus(roots, repo)
    expect(afterStage.files.find((f) => f.path === 'README.md')?.staged).toBe(false)

    await gitDiscard(roots, repo, ['new.txt'])
    const afterDiscard = await gitStatus(roots, repo)
    expect(afterDiscard.files.find((f) => f.path === 'new.txt')).toBeUndefined()

    await gitStage(roots, repo, undefined, true)
    const commit = await gitCommit(roots, repo, 'update readme')
    expect(commit.hash.length).toBeGreaterThanOrEqual(7)
    const clean = await gitStatus(roots, repo)
    expect(clean.files).toHaveLength(0)
  }, 15_000)

  it('lists branches, checks out new branch, and creates/removes worktrees', async () => {
    const { parent, repo } = await makeTempGitRepo()
    const roots = [parent]

    await gitCheckout(roots, repo, 'feat/demo', true)
    const branches = await gitBranches(roots, repo)
    expect(branches.current).toBe('feat/demo')
    expect(branches.branches).toContain('main')
    expect(branches.branches).toContain('feat/demo')

    const wt = await gitCreateWorktree(roots, repo, { branch: 'feat/wt-test' })
    expect(wt.branch).toBe('feat/wt-test')
    expect(wt.main).toBe(false)

    const listed = await gitWorktrees(roots, repo)
    expect(listed.worktrees.length).toBe(2)

    await gitRemoveWorktree(roots, repo, wt.path)
    const afterRemove = await gitWorktrees(roots, repo)
    expect(afterRemove.worktrees.length).toBe(1)
  }, 15_000)
})
