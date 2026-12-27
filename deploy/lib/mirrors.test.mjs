import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  DEFAULT_GITHUB_SOURCE,
  DEFAULT_GITEE_MIRROR,
  DEFAULT_NPM_MIRROR,
  downloadUrl,
  interleaveMirrors,
  parseMirrorDescriptor,
  raceMirrors,
  rankMirrors,
  readMirrorHealth,
  recordMirrorFailure,
  recordMirrorSuccess,
  recordNpmRegistrySuccess,
  resolveGiteeStableTag,
  resolveMirrors,
  resolveNpmRegistries,
} from './mirrors.mjs'

test('resolveMirrors includes Gitee peer mirror by default and supports extensible OSS/R2 static mirrors', () => {
  const defaultList = resolveMirrors({ source: DEFAULT_GITHUB_SOURCE })
  assert.deepEqual(
    defaultList.map((m) => [m.type, m.url]),
    [
      ['github', DEFAULT_GITHUB_SOURCE],
      ['gitee', DEFAULT_GITEE_MIRROR],
    ],
  )

  const withStatic = resolveMirrors({
    source: DEFAULT_GITHUB_SOURCE,
    configuredMirrors: 'https://r2.aiveos.app/aiveos, https://bucket.oss-cn-hangzhou.aliyuncs.com/aiveos/',
    manifestMirrors: ['https://cdn.aiveos.app/releases-mirror'],
  })
  assert.deepEqual(
    withStatic.map((m) => [m.type, m.url]),
    [
      ['github', DEFAULT_GITHUB_SOURCE],
      ['static', 'https://r2.aiveos.app/aiveos'],
      ['static', 'https://bucket.oss-cn-hangzhou.aliyuncs.com/aiveos'],
      ['gitee', DEFAULT_GITEE_MIRROR],
      ['static', 'https://cdn.aiveos.app/releases-mirror'],
    ],
  )

  const disabled = resolveMirrors({
    source: DEFAULT_GITHUB_SOURCE,
    configuredMirrors: 'none',
    manifestMirrors: ['https://r2.aiveos.app/aiveos'],
  })
  assert.deepEqual(
    disabled.map((m) => m.url),
    [DEFAULT_GITHUB_SOURCE],
  )
})

test('rankMirrors deprioritizes failing mirrors and promotes faster healthy mirrors', (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-mirror-health-'))
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }))
  const mirrors = resolveMirrors({
    source: DEFAULT_GITHUB_SOURCE,
    configuredMirrors: 'https://r2.aiveos.app/aiveos',
  })

  const now = 1_700_000_000_000
  recordMirrorFailure(stateDir, DEFAULT_GITHUB_SOURCE, { reason: 'timeout', now })
  recordMirrorSuccess(stateDir, DEFAULT_GITEE_MIRROR, { latencyMs: 120, bytesPerSec: 1_500_000, now })
  recordMirrorSuccess(stateDir, 'https://r2.aiveos.app/aiveos', { latencyMs: 80, bytesPerSec: 4_000_000, now })

  const ranked = rankMirrors(mirrors, readMirrorHealth(stateDir), { now: now + 1000 })
  assert.deepEqual(
    ranked.map((m) => m.url),
    ['https://r2.aiveos.app/aiveos', DEFAULT_GITEE_MIRROR, DEFAULT_GITHUB_SOURCE],
  )
  assert.deepEqual(
    interleaveMirrors(ranked.slice(0, 2), 2).map((m) => m.url),
    ['https://r2.aiveos.app/aiveos', DEFAULT_GITEE_MIRROR, 'https://r2.aiveos.app/aiveos', DEFAULT_GITEE_MIRROR],
  )
})

test('raceMirrors hedges slow primary mirror and aborts losing request', async () => {
  const mirrors = [
    parseMirrorDescriptor('https://github.com/aiveos-app/aiveos'),
    parseMirrorDescriptor('https://gitee.com/aiveos-app/aiveos'),
  ]
  let primaryAborted = false
  const result = await raceMirrors(
    mirrors,
    async (mirror, signal) => {
      if (mirror.type === 'github') {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 2000)
          signal.addEventListener('abort', () => {
            clearTimeout(timer)
            primaryAborted = true
            reject(new Error('aborted'))
          })
        })
        return 'from-github'
      }
      return 'from-gitee'
    },
    { hedgeDelayMs: 40 },
  )
  assert.equal(result.value, 'from-gitee')
  assert.equal(result.mirror.type, 'gitee')
  assert.equal(primaryAborted, true)
})

test('raceMirrors immediately launches secondary when primary fails fast', async () => {
  const mirrors = [
    parseMirrorDescriptor('https://github.com/aiveos-app/aiveos'),
    parseMirrorDescriptor('https://gitee.com/aiveos-app/aiveos'),
  ]
  const startedAt = Date.now()
  const result = await raceMirrors(
    mirrors,
    async (mirror) => {
      if (mirror.type === 'github') throw new Error('feed_unreachable: ECONNRESET')
      return 'ok'
    },
    { hedgeDelayMs: 5000 },
  )
  assert.equal(result.value, 'ok')
  assert.equal(result.mirror.type, 'gitee')
  assert.equal(result.failures.length, 1)
  assert.ok(Date.now() - startedAt < 2000)
})

test('resolveGiteeStableTag ignores prereleases and picks the newest stable tag', async (t) => {
  const server = http.createServer((req, res) => {
    assert.match(req.url, /^\/api\/v5\/repos\/aiveos-app\/aiveos\/releases\?/)
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify([
        { tag_name: 'latest', prerelease: true, created_at: '2026-12-27T12:00:00Z' },
        { tag_name: 'v0.1.10-0.1.20', prerelease: false, created_at: '2026-12-20T12:00:00Z' },
        { tag_name: 'v0.1.12-0.1.25', prerelease: false, created_at: '2026-12-25T12:00:00Z' },
      ]),
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())

  const mirror = parseMirrorDescriptor(`gitee+http://127.0.0.1:${server.address().port}/aiveos-app/aiveos`, {
    allowHttpTest: true,
  })
  const tag = await resolveGiteeStableTag(mirror, { allowHttpTest: true })
  assert.equal(tag, 'v0.1.12-0.1.25')
})

test('downloadUrl rejects HTML login pages and login redirects', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-dl-guard-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const server = http.createServer((req, res) => {
    if (req.url === '/html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<html><body>Please sign in</body></html>')
      return
    }
    if (req.url === '/redirect-login') {
      res.writeHead(302, { location: '/login?redirect=/file' })
      res.end()
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`

  await assert.rejects(downloadUrl(`${base}/html`, path.join(dir, 'a'), { allowHttpTest: true }), /returned HTML/)
  await assert.rejects(
    downloadUrl(`${base}/redirect-login`, path.join(dir, 'b'), { allowHttpTest: true }),
    /login page/,
  )
})

test('resolveNpmRegistries supports China mirror fallback and remembers working mirror', (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-npm-health-'))
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }))

  assert.deepEqual(resolveNpmRegistries({ env: {} }), ['https://registry.npmjs.org', DEFAULT_NPM_MIRROR])
  assert.deepEqual(resolveNpmRegistries({ env: { AIVEOS_NPM_MIRROR: 'none' } }), ['https://registry.npmjs.org'])
  assert.deepEqual(resolveNpmRegistries({ env: { AIVEOS_NPM_REGISTRY: 'https://npm.internal.test' } }), [
    'https://npm.internal.test',
    DEFAULT_NPM_MIRROR,
  ])

  recordNpmRegistrySuccess(stateDir, DEFAULT_NPM_MIRROR)
  assert.deepEqual(resolveNpmRegistries({ env: {}, health: readMirrorHealth(stateDir) }), [
    DEFAULT_NPM_MIRROR,
    'https://registry.npmjs.org',
  ])
})
