import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { FILE_UPLOAD_CHUNK_BYTES, type FileUploadRequest } from '@aiveos/protocol/file-upload'
import type { Config } from '../config.js'
import { registerFileRoutes } from './files.js'

const base = '/api/files/uploads'
const id = 'f'.repeat(32)
let dir: string
let workspace: string
let app: ReturnType<typeof Fastify>

function makeApp() {
  const instance = Fastify()
  registerFileRoutes(instance, {
    workspaceRoots: [workspace],
    authDisabled: true,
    stateDir: path.join(dir, 'state'),
  } as Config)
  return instance
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-file-upload-'))
  workspace = path.join(dir, 'workspace')
  fs.mkdirSync(workspace)
  app = makeApp()
})

afterEach(async () => {
  await app.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

function start(overrides: Partial<FileUploadRequest> = {}) {
  return app.inject({
    method: 'POST',
    url: base,
    payload: {
      id,
      directory: workspace,
      type: 'file',
      size: 6,
      relativePath: 'nested/data.bin',
      policy: 'ask',
      ...overrides,
    },
  })
}

function write(offset: number, bytes: Buffer) {
  return app.inject({
    method: 'PUT',
    url: base + '/' + id + '/chunk?offset=' + offset,
    headers: { 'content-type': 'application/octet-stream' },
    payload: bytes,
  })
}

it('advertises direct upload without exposing ICE server settings', async () => {
  const result = await app.inject(base + '/capabilities')
  expect(result.statusCode).toBe(200)
  expect(result.json()).toEqual({ chunkBytes: FILE_UPLOAD_CHUNK_BYTES, webRtc: true })
})

it('persists exact byte offsets across a service restart and publishes only after completion', async () => {
  const file = path.join(workspace, 'nested', 'data.bin')
  expect((await start()).json()).toMatchObject({ offset: 0 })
  expect((await write(0, Buffer.from([0, 128, 255]))).json()).toMatchObject({ offset: 3 })
  expect((await write(0, Buffer.from([0, 128, 255]))).statusCode).toBe(409)
  expect(fs.existsSync(file)).toBe(false)
  const hidden = await app.inject('/api/files?hidden=true&path=' + encodeURIComponent(path.dirname(file)))
  expect(hidden.json().data).toEqual([])

  await app.close()
  app = makeApp()
  expect((await app.inject(base + '/' + id)).json()).toMatchObject({ offset: 3 })
  expect((await start()).json()).toMatchObject({ offset: 3 })
  expect((await write(3, Buffer.from([1, 2, 3]))).json()).toMatchObject({ offset: 6 })
  const commit = () => app.inject({ method: 'POST', url: base + '/' + id + '/complete', payload: { policy: 'ask' } })
  expect((await commit()).json()).toMatchObject({ state: 'complete', entry: { path: file } })
  expect((await commit()).json()).toMatchObject({ state: 'complete', entry: { path: file } })
  expect(fs.readFileSync(file)).toEqual(Buffer.from([0, 128, 255, 1, 2, 3]))
})

it('retains received bytes when a destination appears, supports all conflict choices, and cancels partials', async () => {
  const file = path.join(workspace, 'data.bin')
  expect((await start({ relativePath: 'data.bin', size: 1 })).statusCode).toBe(200)
  expect((await write(0, Buffer.of(9))).statusCode).toBe(200)
  fs.writeFileSync(file, Buffer.of(3))
  const complete = (policy: string) =>
    app.inject({ method: 'POST', url: base + '/' + id + '/complete', payload: { policy } })
  expect((await complete('ask')).statusCode).toBe(409)
  expect(fs.readFileSync(file)).toEqual(Buffer.of(3))
  const result = await complete('keepBoth')
  expect(result.json()).toMatchObject({ state: 'complete', entry: { name: 'data (1).bin' } })
  expect(fs.readFileSync(result.json().entry.path)).toEqual(Buffer.of(9))

  const replace = 'a'.repeat(32)
  expect((await start({ id: replace, relativePath: 'data.bin', size: 0, policy: 'replace' })).statusCode).toBe(200)
  const replaced = await app.inject({
    method: 'POST',
    url: base + '/' + replace + '/complete',
    payload: { policy: 'replace' },
  })
  expect(replaced.json()).toMatchObject({ state: 'complete', entry: { name: 'data.bin' } })
  expect(fs.statSync(file).size).toBe(0)
  expect((await start({ id: 'b'.repeat(32), relativePath: 'data.bin', policy: 'skip' })).json()).toMatchObject({
    state: 'skipped',
  })

  const cancel = 'c'.repeat(32)
  await start({ id: cancel, relativePath: 'c.bin' })
  await app.inject({
    method: 'PUT',
    url: base + '/' + cancel + '/chunk?offset=0',
    headers: { 'content-type': 'application/octet-stream' },
    payload: Buffer.of(2),
  })
  expect((await app.inject({ method: 'DELETE', url: base + '/' + cancel })).json()).toMatchObject({
    state: 'cancelled',
  })
  expect(fs.readdirSync(workspace).sort()).toEqual(['data (1).bin', 'data.bin'])
})

it('blocks escaping paths and oversized chunks and preserves empty folders', async () => {
  expect((await start({ directory: dir })).statusCode).toBe(403)
  expect((await start({ relativePath: '../outside.dat' })).statusCode).toBe(400)
  expect((await start()).statusCode).toBe(200)
  expect((await write(0, Buffer.alloc(FILE_UPLOAD_CHUNK_BYTES + 1))).statusCode).toBe(413)
  expect((await app.inject(base + '/' + id)).json()).toMatchObject({ offset: 0 })
  const folderId = 'd'.repeat(32)
  expect((await start({ id: folderId, type: 'directory', size: 0, relativePath: 'nested/空目录' })).statusCode).toBe(
    200,
  )
  expect(
    (await app.inject({ method: 'POST', url: base + '/' + folderId + '/complete', payload: {} })).json(),
  ).toMatchObject({ state: 'complete', entry: { type: 'directory', name: '空目录' } })
  expect(fs.readdirSync(path.join(workspace, 'nested', '空目录'))).toEqual([])
})
