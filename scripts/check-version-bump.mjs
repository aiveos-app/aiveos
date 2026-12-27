/**
 * Determine whether a GitHub Actions push changed the version field of
 * `apps/server/package.json` or `apps/web/package.json`.
 *
 * Non-push events (pull_request, workflow_dispatch) and pushes without a valid
 * base commit default to running.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const VERSION_FILES = ['apps/server/package.json', 'apps/web/package.json']
const ZERO_SHA_RE = /^0+$/

function git(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
}

function readVersionAtRef(ref, file, cwd) {
  const res = git(['show', `${ref}:${file}`], cwd)
  if (res.status !== 0) return null
  try {
    const parsed = JSON.parse(res.stdout)
    return typeof parsed?.version === 'string' ? parsed.version : null
  } catch {
    return null
  }
}

export function checkVersionBump({
  eventName = process.env.GITHUB_EVENT_NAME ?? 'push',
  before = process.env.GITHUB_EVENT_BEFORE ?? '',
  after = process.env.GITHUB_SHA ?? 'HEAD',
  cwd = process.cwd(),
  fetchMissing = true,
  files = VERSION_FILES,
} = {}) {
  if (eventName !== 'push') {
    return { shouldRun: true, reason: `event ${eventName} always runs` }
  }
  const base = String(before ?? '').trim()
  if (!base || ZERO_SHA_RE.test(base)) {
    return { shouldRun: true, reason: 'no base commit for comparison' }
  }
  if (git(['cat-file', '-e', `${base}^{commit}`], cwd).status !== 0 && fetchMissing) {
    git(['fetch', '--no-tags', '--depth=1', 'origin', base], cwd)
  }
  if (git(['cat-file', '-e', `${base}^{commit}`], cwd).status !== 0) {
    return { shouldRun: true, reason: `base commit ${base.slice(0, 12)} unavailable` }
  }
  const changes = []
  for (const file of files) {
    const prev = readVersionAtRef(base, file, cwd)
    const next = readVersionAtRef(after, file, cwd)
    if (prev !== next) changes.push(`${file}: ${prev ?? 'none'} -> ${next ?? 'none'}`)
  }
  if (changes.length > 0) {
    return { shouldRun: true, reason: changes.join(', '), changes }
  }
  return { shouldRun: false, reason: 'no server/web package.json version change', changes: [] }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = checkVersionBump()
  console.log(`version-gate: should_run=${result.shouldRun} (${result.reason})`)
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `should_run=${result.shouldRun}\n`)
  }
}
