import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { syncGiteeRelease } from '../../scripts/sync-gitee-release.mjs'
import { sha256 } from './common.mjs'

function makePackage(t, { tag = 'latest', commit = 'a'.repeat(40), buildId = '10-1', signed = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-gitee-sync-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const short = commit.slice(0, 12)
  const stamp = tag === 'latest' ? `${short}-b${buildId}` : short
  const write = (name, body = `${name}:${commit}:${buildId}\n`) => {
    const filePath = path.join(dir, name)
    fs.writeFileSync(filePath, body)
    return {
      file: name,
      url: `https://github.com/aiveos-app/aiveos/releases/download/${tag}/${name}`,
      bytes: fs.statSync(filePath).size,
      sha256: sha256(filePath),
    }
  }
  const app = write(`aiveos-app-${stamp}.tar.gz`)
  const manager = write(`aiveos-manager-${stamp}.tar.gz`)
  const installers = Object.fromEntries(
    ['hub-install.sh', 'runner-install.sh', 'hub-install.ps1', 'runner-install.ps1'].map((name) => [name, write(name)]),
  )
  const manifest = {
    format: 2,
    repository: 'aiveos-app/aiveos',
    tag,
    channel: tag === 'latest' ? 'latest' : 'stable',
    commit,
    ...(tag === 'latest' ? { buildId } : {}),
    dirty: false,
    serverVersion: '1.0.0',
    webVersion: '1.0.0',
    artifacts: { app, manager },
    installers,
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
  if (signed) fs.writeFileSync(path.join(dir, 'manifest.sig'), 'fake-sig\n')
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${app.sha256}  ${app.file}\n`)
  return { dir, manifest, app, manager }
}

function mockGiteeApi() {
  const state = {
    releases: new Map(),
    attachments: new Map(),
    operations: [],
    nextReleaseId: 10,
    nextAttachId: 100,
  }
  const response = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  })
  const fetchImpl = async (rawUrl, init = {}) => {
    const url = new URL(rawUrl)
    const method = (init.method ?? 'GET').toUpperCase()
    const prefix = '/api/v5/repos/aiveos-app/aiveos'
    assert.ok(url.pathname.startsWith(prefix), `Unexpected path: ${url.pathname}`)
    const rest = url.pathname.slice(prefix.length)

    const tagMatch = /^\/releases\/tags\/([^/]+)$/.exec(rest)
    if (tagMatch && method === 'GET') {
      const release = state.releases.get(decodeURIComponent(tagMatch[1]))
      // Gitee OpenAPI v5 returns HTTP 200 with JSON `null` when a tag has no release yet.
      return release ? response(200, release) : response(200, null)
    }
    if (rest === '/releases' && method === 'POST') {
      const body = JSON.parse(init.body)
      const release = { id: state.nextReleaseId++, ...body }
      state.releases.set(body.tag_name, release)
      state.attachments.set(release.id, [])
      state.operations.push(`create-release:${body.tag_name}`)
      return response(201, release)
    }
    const patchMatch = /^\/releases\/(\d+)$/.exec(rest)
    if (patchMatch && method === 'PATCH') {
      const id = Number(patchMatch[1])
      const body = JSON.parse(init.body)
      state.operations.push(`patch-release:${body.tag_name}`)
      return response(200, { id, ...body })
    }
    const attachListMatch = /^\/releases\/(\d+)\/attach_files$/.exec(rest)
    if (attachListMatch && method === 'GET') {
      const id = Number(attachListMatch[1])
      return response(200, state.attachments.get(id) ?? [])
    }
    if (attachListMatch && method === 'POST') {
      const id = Number(attachListMatch[1])
      const file = init.body.get('file')
      const bytes = Buffer.from(await file.arrayBuffer())
      const asset = { id: state.nextAttachId++, name: file.name, size: bytes.length }
      state.attachments.get(id).push(asset)
      state.operations.push(`upload:${file.name}`)
      return response(201, asset)
    }
    const deleteAttachMatch = /^\/releases\/(\d+)\/attach_files\/(\d+)$/.exec(rest)
    if (deleteAttachMatch && method === 'DELETE') {
      const releaseId = Number(deleteAttachMatch[1])
      const attachId = Number(deleteAttachMatch[2])
      const list = state.attachments.get(releaseId) ?? []
      const removed = list.find((item) => item.id === attachId)
      state.attachments.set(
        releaseId,
        list.filter((item) => item.id !== attachId),
      )
      state.operations.push(`delete:${removed?.name ?? attachId}`)
      return response(204)
    }
    throw new Error(`Unexpected Gitee API call: ${method} ${rest}`)
  }
  return { state, fetchImpl }
}

test('syncGiteeRelease creates a stable release and uploads archives before manifests', async (t) => {
  const pkg = makePackage(t, { tag: 'v0.1.50-0.1.80', commit: '1'.repeat(40) })
  const api = mockGiteeApi()
  await syncGiteeRelease({
    dir: pkg.dir,
    repository: 'aiveos-app/aiveos',
    token: 'secret-token',
    tag: 'v0.1.50-0.1.80',
    fetchImpl: api.fetchImpl,
  })
  assert.equal(api.state.releases.get('v0.1.50-0.1.80').prerelease, false)
  const uploads = api.state.operations.filter((op) => op.startsWith('upload:'))
  assert.ok(uploads.indexOf(`upload:${pkg.app.file}`) < uploads.indexOf('upload:manifest.json'))
  assert.ok(uploads.includes('upload:manifest.sig'))
})

test('syncGiteeRelease updates rolling latest release, skips identical archives and prunes older ones', async (t) => {
  const api = mockGiteeApi()
  const first = makePackage(t, { tag: 'latest', commit: 'a'.repeat(40), buildId: '1-1' })
  const second = makePackage(t, { tag: 'latest', commit: 'b'.repeat(40), buildId: '2-1' })
  const third = makePackage(t, { tag: 'latest', commit: 'c'.repeat(40), buildId: '3-1' })

  await syncGiteeRelease({ dir: first.dir, repository: 'aiveos-app/aiveos', token: 't', fetchImpl: api.fetchImpl })
  await syncGiteeRelease({ dir: second.dir, repository: 'aiveos-app/aiveos', token: 't', fetchImpl: api.fetchImpl })
  const { releaseId } = await syncGiteeRelease({
    dir: third.dir,
    repository: 'aiveos-app/aiveos',
    token: 't',
    fetchImpl: api.fetchImpl,
  })

  const names = api.state.attachments.get(releaseId).map((item) => item.name)
  assert.ok(!names.includes(first.app.file), 'oldest app archive should be pruned')
  assert.ok(names.includes(second.app.file), 'previous app archive should be retained')
  assert.ok(names.includes(third.app.file), 'current app archive should exist')
  assert.ok(names.includes('manifest.json'))
  assert.ok(names.includes('manifest.sig'))

  // Re-running with the exact same snapshot skips re-uploading immutable archives.
  api.state.operations.length = 0
  await syncGiteeRelease({ dir: third.dir, repository: 'aiveos-app/aiveos', token: 't', fetchImpl: api.fetchImpl })
  assert.ok(!api.state.operations.includes(`upload:${third.app.file}`))
  assert.ok(!api.state.operations.includes(`upload:${third.manager.file}`))
  assert.ok(api.state.operations.includes('upload:manifest.json'))
})
