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
  gitDiffSnapshot,
  gitRemoveWorktree,
  gitStage,
  gitStageHunk,
  gitWorktreeTarget,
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

  it('keeps staged and working changes separate and applies only the selected current hunk', async () => {
    const { repo } = await makeTempGitRepo()
    const roots = [repo]
    const file = path.join(repo, 'README.md')
    const base = Array.from({ length: 24 }, (_, i) => 'row-' + i).join('\n') + '\n'
    await fs.writeFile(file, base)
    await gitStage(roots, repo, ['README.md'])
    const before = await gitStatus(roots, repo)
    const changed = base.replace('row-1\n', 'first\n').replace('row-21\n', 'last\n')
    await fs.writeFile(file, changed)
    const staged = await gitFileDiff(roots, repo, { staged: true })
    expect(staged).toContain('+row-1\n')
    expect(staged).not.toContain('+first')
    const working = await gitFileDiff(roots, repo, { staged: false })
    expect(working).not.toContain('-hello')
    const [, first, last] = working.split(/(?=^@@ -)/m)
    expect(first).toContain('+first')
    expect(last).toContain('+last')
    await gitStageHunk(roots, repo, 'README.md', first)
    const after = await gitStatus(roots, repo)
    expect(after.stagedRevision).not.toBe(before.stagedRevision)
    expect(after.files[0]).toMatchObject({ staged: true, unstaged: true })
    const cached = await gitFileDiff(roots, repo, { staged: true })
    expect(cached).toContain('+first')
    expect(cached).not.toContain('+last')
    expect(await gitFileDiff(roots, repo, { staged: false })).toContain('+last')
    await expect(gitStageHunk(roots, repo, 'README.md', first)).rejects.toMatchObject({ status: 409 })
    await expect(gitStageHunk(roots, repo, 'README.md', last.replace('+last', '+unexpected'))).rejects.toMatchObject({
      status: 409,
    })
    await expect(gitCommit(roots, repo, 'stale', before.stagedRevision)).rejects.toMatchObject({ status: 409 })
    expect((await gitStatus(roots, repo)).stagedRevision).toBe(after.stagedRevision)
  }, 20000)

  it('rejects empty selection, treats pathspecs literally, and validates worktree paths without creating them', async () => {
    const { repo, parent } = await makeTempGitRepo()
    await fs.writeFile(path.join(repo, '[1].txt'), 'literal')
    await fs.writeFile(path.join(repo, '1.txt'), 'untouched')
    await expect(gitStage([repo], repo, [])).rejects.toMatchObject({ status: 400 })
    await gitStage([repo], repo, ['[1].txt'])
    await expect(gitUnstage([repo], repo, [])).rejects.toMatchObject({ status: 400 })
    expect((await gitStatus([repo], repo)).files.filter((f) => f.staged).map((f) => f.path)).toEqual(['[1].txt'])
    await expect(gitWorktreeTarget([repo], repo, 'feat/checkout')).rejects.toMatchObject({ status: 403 })
    await expect(gitWorktreeTarget([parent], repo, 'other', repo)).rejects.toMatchObject({ status: 409 })
    const { targetPath } = await gitWorktreeTarget([parent], repo, 'feat/checkout')
    expect(targetPath).toBe(path.join(parent, 'repo-feat-checkout'))
    await expect(fs.stat(targetPath)).rejects.toMatchObject({ code: 'ENOENT' })
  }, 15000)

  it('resolves diff links from a subdirectory and rejects paths in a different repository', async () => {
    const { parent, repo } = await makeTempGitRepo()
    const folder = path.join(repo, 'sub')
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, 'item.ts'), 'export const item=1')
    const snapshot = await gitDiffSnapshot([parent], folder)
    expect(snapshot.repoRoot).toBe(repo)
    expect(snapshot.diff).toContain('+++ b/sub/item.ts')
    await expect(gitDiffSnapshot([parent], repo, { path: parent })).rejects.toMatchObject({ status: 403 })
    await expect(gitDiscard([parent], repo, ['sub'])).rejects.toMatchObject({ status: 409 })
    expect(await fs.readFile(path.join(folder, 'item.ts'), 'utf8')).toContain('item=1')
  }, 15000)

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
