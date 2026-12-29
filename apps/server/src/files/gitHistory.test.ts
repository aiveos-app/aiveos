import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gitCommitDiff, gitLog } from './gitHistory.js'

describe('gitHistory', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('lists paginated commits with refs and loads commit diffs', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-git-history-'))
    dirs.push(tmp)
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmp, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'dev@example.com'], { cwd: tmp, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Dev User'], { cwd: tmp, stdio: 'ignore' })

    // Empty repo before first commit
    const empty = await gitLog([tmp], tmp)
    expect(empty.isRepo).toBe(true)
    expect(empty.commits).toEqual([])
    expect(empty.hasMore).toBe(false)

    fs.writeFileSync(path.join(tmp, 'a.txt'), 'v1\n', 'utf8')
    execFileSync('git', ['add', 'a.txt'], { cwd: tmp, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'first commit'], { cwd: tmp, stdio: 'ignore' })
    execFileSync('git', ['tag', 'v0.1.0'], { cwd: tmp, stdio: 'ignore' })

    fs.writeFileSync(path.join(tmp, 'a.txt'), 'v1\nv2\n', 'utf8')
    fs.writeFileSync(path.join(tmp, 'b.txt'), 'hello\n', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: tmp, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'second commit', '-m', 'detailed body line'], { cwd: tmp, stdio: 'ignore' })

    const page1 = await gitLog([tmp], tmp, { limit: 1, skip: 0 })
    expect(page1.isRepo).toBe(true)
    expect(page1.hasMore).toBe(true)
    expect(page1.commits).toHaveLength(1)
    expect(page1.commits[0].subject).toBe('second commit')
    expect(page1.commits[0].author).toBe('Dev User')
    expect(page1.commits[0].refs.some((r) => r.kind === 'head' && r.name === 'main')).toBe(true)

    const page2 = await gitLog([tmp], tmp, { limit: 5, skip: 1 })
    expect(page2.hasMore).toBe(false)
    expect(page2.commits).toHaveLength(1)
    expect(page2.commits[0].subject).toBe('first commit')
    expect(page2.commits[0].refs.some((r) => r.kind === 'tag' && r.name === 'v0.1.0')).toBe(true)

    const fullDiff = await gitCommitDiff([tmp], tmp, page1.commits[0].hash)
    expect(fullDiff.subject).toBe('second commit')
    expect(fullDiff.body).toBe('detailed body line')
    expect(fullDiff.files.map((f) => f.path).sort()).toEqual(['a.txt', 'b.txt'])
    expect(fullDiff.diff).toContain('+v2')
    expect(fullDiff.diff).toContain('+hello')

    const scopedDiff = await gitCommitDiff([tmp], tmp, page1.commits[0].hash, 'a.txt')
    expect(scopedDiff.diff).toContain('+v2')
    expect(scopedDiff.diff).not.toContain('+hello')

    await expect(gitCommitDiff([tmp], tmp, '--invalid')).rejects.toThrow(/哈希/)
  })
})
