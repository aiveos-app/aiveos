import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { checkVersionBump } from '../../scripts/check-version-bump.mjs'

function git(cwd, args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`)
  return res.stdout.trim()
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

function initRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-version-gate-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  git(dir, ['init'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'user.name', 'Test'])
  writeJson(path.join(dir, 'apps/server/package.json'), { name: '@aiveos/server', version: '0.1.10' })
  writeJson(path.join(dir, 'apps/web/package.json'), { name: '@aiveos/web', version: '0.1.20' })
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'init'])
  return dir
}

test('checkVersionBump skips when package.json changes without a version bump', (t) => {
  const dir = initRepo(t)
  const before = git(dir, ['rev-parse', 'HEAD'])
  writeJson(path.join(dir, 'apps/server/package.json'), {
    name: '@aiveos/server',
    version: '0.1.10',
    dependencies: { foo: '^1.0.0' },
  })
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'chore: add dep without bumping version'])
  const after = git(dir, ['rev-parse', 'HEAD'])

  const result = checkVersionBump({ eventName: 'push', before, after, cwd: dir, fetchMissing: false })
  assert.equal(result.shouldRun, false)
})

test('checkVersionBump triggers when server or web version changes across one or more commits', (t) => {
  const dir = initRepo(t)
  const before = git(dir, ['rev-parse', 'HEAD'])
  writeJson(path.join(dir, 'apps/web/package.json'), { name: '@aiveos/web', version: '0.1.21' })
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'feat(web): bump version'])
  fs.writeFileSync(path.join(dir, 'README.md'), 'docs\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'docs: follow-up'])
  const after = git(dir, ['rev-parse', 'HEAD'])

  const result = checkVersionBump({ eventName: 'push', before, after, cwd: dir, fetchMissing: false })
  assert.equal(result.shouldRun, true)
  assert.match(result.reason, /apps\/web\/package\.json: 0\.1\.20 -> 0\.1\.21/)
})

test('checkVersionBump always runs for pull_request, workflow_dispatch, and missing base commit', (t) => {
  const dir = initRepo(t)
  const head = git(dir, ['rev-parse', 'HEAD'])
  assert.equal(checkVersionBump({ eventName: 'pull_request', before: head, after: head, cwd: dir }).shouldRun, true)
  assert.equal(
    checkVersionBump({ eventName: 'workflow_dispatch', before: head, after: head, cwd: dir }).shouldRun,
    true,
  )
  assert.equal(
    checkVersionBump({ eventName: 'push', before: '0'.repeat(40), after: head, cwd: dir, fetchMissing: false })
      .shouldRun,
    true,
  )
})
