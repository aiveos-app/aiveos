import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import websocket from '@fastify/websocket'
import Fastify from 'fastify'
import { hashPin } from '../../../server/dist/config.js'
import { SessionColors } from '../../../server/dist/providers/sessionColors.js'
import { registerTerminal } from '../../../server/dist/ws/terminal.js'

export const threadId = '00000000-0000-4000-8000-000000000001'
export const requestId = 'approval-shared'
export const cwd = '/fixture/same-repo'
export const filePath = `${cwd}/same.txt`
export const pin = randomBytes(8).toString('hex')
export const key = () => randomBytes(32).toString('hex')
export const base = mkdtempSync(path.join(os.tmpdir(), 'aiveos-browser-hub-'))
export const shell =
  process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/sh'
export const readMarker = process.platform === 'win32' ? 'type' : 'cat'

export const config = {
  host: '127.0.0.1',
  port: 0,
  secret: key(),
  pinHash: hashPin(pin),
  authDisabled: false,
  sessionTtlMs: 600_000,
  sessionVersion: 1,
  workspaceRoots: [],
  codex: { port: 0 },
  opencode: { port: 0 },
  stateDir: base,
  agentsDir: base,
  installDir: base,
  releaseDir: base,
  update: { enabled: false, channel: 'stable', ttlMs: 0 },
  webDist: fileURLToPath(new URL('../../dist', import.meta.url)),
  trustProxy: false,
  terminal: { enabled: true, shell: '', idleTimeoutMs: 60_000 },
  logLevel: 'silent',
}

export const runners = [
  { id: 'local', name: '本机' },
  { id: 'build', name: '构建机' },
].map((runner) => ({
  ...runner,
  token: key(),
  serviceToken: key(),
  turns: [],
  sent: [],
  sockets: new Set(),
  terminals: [],
}))

function session(runner) {
  return {
    id: threadId,
    provider: 'codex',
    title: `会话 · ${runner.name}`,
    preview: '',
    cwd,
    model: 'fixture-model',
    status: 'idle',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    needsAttention: false,
  }
}

function message(id, role, text) {
  return { kind: 'message', id, role, text, status: 'completed' }
}

export function event(runner, value) {
  for (const socket of runner.sockets) socket.send(JSON.stringify({ type: 'event', event: value }))
}

export async function startFixture(runner) {
  const directory = path.join(base, runner.id)
  mkdirSync(directory)
  runner.marker = `smoke-${runner.id}-${randomBytes(8).toString('hex')}`
  runner.markerFile = `pty-marker-${runner.id}.txt`
  writeFileSync(path.join(directory, runner.markerFile), runner.marker)
  const app = Fastify({
    rewriteUrl(request) {
      const url = new URL(request.url, 'http://127.0.0.1')
      if (url.pathname !== '/ws/terminal') return request.url
      // The same browser workspace path resolves to each Runner's own native directory.
      runner.terminals.push({ cwd: url.searchParams.get('cwd'), id: url.searchParams.get('id') })
      if (url.searchParams.get('cwd') === cwd) url.searchParams.set('cwd', directory)
      return `${url.pathname}${url.search}`
    },
  })
  runner.app = app
  await app.register(websocket)
  app.addHook('onRequest', async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${runner.serviceToken}`)
      return reply.code(401).send({ error: 'private' })
  })
  runner.file = path.join(directory, 'same.txt')
  writeFileSync(runner.file, `${runner.name} 文件内容`)
  app.get('/api/projects', () => ({ data: [{ id: 'root-shared', name: 'same-repo', path: cwd, isGitRepo: true }] }))
  app.get('/api/sessions', () => ({ data: [session(runner)] }))
  app.get(`/api/sessions/${threadId}`, () => ({ session: session(runner), turns: runner.turns }))
  app.post(`/api/sessions/${threadId}/open`, () => session(runner))
  app.get('/api/providers', () => ({ default: 'codex', data: [{ id: 'codex', name: 'Codex', available: true }] }))
  app.get('/api/providers/codex/quota', (req) => ({
    data: { updatedAt: Date.now(), windows: [{ minutes: 300, remaining: req.query.refresh === '1' ? 61 : 73 }] },
  }))
  app.get('/api/providers/codex/models', () => ({
    data: [{ id: 'fixture-model', displayName: 'Fixture model', efforts: [] }],
  }))
  app.get('/api/files', () => ({ data: [{ name: 'same.txt', path: filePath, type: 'file' }] }))
  const file = () => {
    const text = readFileSync(runner.file, 'utf8')
    return { path: filePath, text, truncated: false, bytes: Buffer.byteLength(text), rev: runner.id }
  }
  app.get('/api/files/content', (request) => {
    assert.equal(request.query.path, filePath)
    return file()
  })
  app.put('/api/files/content', (request) => {
    assert.equal(request.body.path, filePath)
    writeFileSync(runner.file, request.body.text)
    return file()
  })
  app.get('/api/features', () => ({ terminal: true, terminalReason: null, terminalShells: [shell] }))
  const selection = { channel: 'stable', commit: 'a'.repeat(40), tag: 'v0.2.0' }
  const latest = { ...selection, serverVersion: '0.2.0', webVersion: '0.2.0' }
  let updateJob
  app.get('/api/system/update', () => ({
    supported: Boolean(runner.updatesSupported),
    sharedInstall: runner.id === 'local',
    channel: selection.channel,
    current: updateJob ? latest : { channel: selection.channel, serverVersion: '0.1.0', webVersion: '0.1.0' },
    latest,
    updateAvailable: Boolean(runner.updatesSupported && !updateJob),
    activeTasks: false,
    job: updateJob ? { ...updateJob, status: 'succeeded', phase: 'done' } : null,
  }))
  app.post('/api/system/update', (request, reply) => {
    assert.equal(runner.updatesSupported, true)
    assert.deepEqual(request.body, { ...selection, requireIdle: true })
    updateJob = { id: 'fixture-update', status: 'running', phase: 'restarting', target: selection }
    return reply.code(202).send({ job: updateJob })
  })
  const colors = new SessionColors(directory)
  colors.onChange = (changedThreadId, color) => {
    for (const peer of runner.sockets)
      peer.send(JSON.stringify({ type: 'session.color', threadId: changedThreadId, color }))
  }
  app.get('/ws', { websocket: true }, (socket) => {
    runner.sockets.add(socket)
    socket.on('close', () => runner.sockets.delete(socket))
    socket.send(
      JSON.stringify({ type: 'hello', subscribed: [], pendingApprovalIds: [], sessionColors: colors.snapshot() }),
    )
    socket.on('message', (raw) => {
      const value = JSON.parse(raw.toString())
      if (value.type === 'subscribe' || value.type === 'unsubscribe') return
      if (value.type === 'ping') {
        socket.send(JSON.stringify({ type: 'pong' }))
        return
      }
      if (value.type === 'session.color') {
        colors.set(value.threadId, value.color)
        socket.send(JSON.stringify({ type: 'ack', requestId: value.clientRequestId, ok: true }))
        return
      }
      runner.sent.push(value)
      socket.send(JSON.stringify({ type: 'ack', requestId: value.clientRequestId, ok: true }))
      if (value.type === 'answerApproval') {
        event(runner, { kind: 'approval.resolved', threadId, requestId: value.requestId })
        return
      }
      assert.equal(value.type, 'startTurn')
      const turnId = `turn-${runner.turns.length}`
      const prompt = value.input.find(({ type }) => type === 'text').text
      const items = [
        message(`${turnId}-user`, 'user', prompt),
        message(`${turnId}-reply`, 'assistant', `${runner.name} 回复 ${prompt}`),
      ]
      runner.turns.push({ id: turnId, items, status: 'completed' })
      event(runner, { kind: 'turn.started', threadId, turnId })
      for (const item of items) event(runner, { kind: 'item.completed', threadId, turnId, item })
      event(runner, { kind: 'turn.completed', threadId, turnId, status: 'completed' })
    })
  })
  // Each execution service is already protected by its private bridge token.
  registerTerminal(app, {
    ...config,
    authDisabled: true,
    workspaceRoots: [directory],
    terminal: { ...config.terminal, shell },
  })
  runner.localUrl = await app.listen({ host: '127.0.0.1', port: 0 })
}

export async function until(condition, label, timeout = 8000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await condition()) return
    await delay(25)
  }
  throw new Error(`Timed out: ${label}`)
}

export async function send(pane, input, expected) {
  await pane.locator('textarea').fill(input)
  await pane.getByRole('button', { name: '发送', exact: true }).click()
  await pane.getByText(expected, { exact: true }).waitFor()
}
