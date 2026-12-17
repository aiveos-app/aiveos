import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, writeSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import websocket from '@fastify/websocket'
import Fastify from 'fastify'
import { chromium } from 'playwright'
import { hashPin } from '../../server/dist/config.js'
import { connectRunner } from '../../server/dist/distributed/bridge.js'
import { SessionColors } from '../../server/dist/providers/sessionColors.js'
import { createHub, tokenHash } from '../../server/dist/distributed/hubApp.js'
import { RunnerStore } from '../../server/dist/distributed/runnerStore.js'
import { registerTerminal } from '../../server/dist/ws/terminal.js'

const threadId = '00000000-0000-4000-8000-000000000001'
const requestId = 'approval-shared'
const cwd = '/fixture/same-repo'
const filePath = `${cwd}/same.txt`
const pin = randomBytes(8).toString('hex')
const key = () => randomBytes(32).toString('hex')
const base = mkdtempSync(path.join(os.tmpdir(), 'aiveos-browser-hub-'))
const shell =
  process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/sh'
const readMarker = process.platform === 'win32' ? 'type' : 'cat'
const config = {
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
  webDist: fileURLToPath(new URL('../dist', import.meta.url)),
  trustProxy: false,
  terminal: { enabled: true, shell: '', idleTimeoutMs: 60_000 },
  logLevel: 'silent',
}
const runners = [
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

function event(runner, value) {
  for (const socket of runner.sockets) socket.send(JSON.stringify({ type: 'event', event: value }))
}

async function startFixture(runner) {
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
  colors.onChange = (threadId, color) => {
    for (const peer of runner.sockets) peer.send(JSON.stringify({ type: 'session.color', threadId, color }))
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

async function until(condition, label, timeout = 8000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await condition()) return
    await delay(25)
  }
  throw new Error(`Timed out: ${label}`)
}

async function send(pane, input, expected) {
  await pane.locator('textarea').fill(input)
  await pane.getByRole('button', { name: '发送', exact: true }).click()
  await pane.getByText(expected, { exact: true }).waitFor()
}

async function verifyPeerHandoff(browser, url, runner, interrupt) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const peerPath = `/r/${runner.id}/api/workbench/peer`
  const gate = Promise.withResolvers()
  let blockOffers = false
  let peerId
  let readyChat
  let chatOnHub
  let terminalOnHub
  const terminalReady = []
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname === peerPath && response.ok()) peerId = (await response.json()).id
  })
  page.on('websocket', (socket) => {
    const pathname = new URL(socket.url()).pathname
    if (pathname === `/r/${runner.id}/ws`) {
      socket.on('framereceived', ({ payload }) => {
        if (JSON.parse(payload.toString()).type === 'hello') readyChat = socket
      })
      socket.on('framesent', ({ payload }) => {
        if (JSON.parse(payload.toString()).type === 'startTurn') chatOnHub = socket
      })
    } else if (pathname === `/r/${runner.id}/ws/terminal`) {
      socket.on('framereceived', ({ payload }) => {
        const frame = JSON.parse(payload.toString())
        if (frame.type !== 'ready') return
        terminalReady.push(frame)
        terminalOnHub = socket
      })
    }
  })
  await page.route(`**${peerPath}`, async (route) => {
    await gate.promise
    if (blockOffers) await route.abort()
    else await route.continue()
  })

  const markerFile = 'handoff.txt'
  const markerPath = path.join(base, runner.id, markerFile)
  writeFileSync(markerPath, '')
  const expectedMarkers = []
  async function writeMarker(marker) {
    const input = page.locator('.xterm:visible .xterm-helper-textarea')
    await input.focus()
    await page.keyboard.type(`echo ${marker} >> ${markerFile}`)
    await page.keyboard.press('Enter')
    expectedMarkers.push(marker)
    const markers = () =>
      readFileSync(markerPath, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trim())
    await until(() => markers().includes(marker), `terminal executed ${marker}`)
    assert.deepEqual(markers(), expectedMarkers)
  }

  try {
    await page.goto(`${url}/workbench?runner=${runner.id}&thread=${threadId}`)
    await page.locator('#login-pin').fill(pin)
    await page.getByRole('button', { name: '连接', exact: true }).click()
    const pane = page
      .locator('.workbench-panes')
      .getByRole('region', { name: `会话 · ${runner.name} · ${runner.name}` })
    const prompts = ['handoff-before', 'handoff-direct', 'handoff-fallback']
    await send(pane, prompts[0], `${runner.name} 回复 ${prompts[0]}`)
    await page.getByRole('button', { name: '终端抽屉', exact: true }).click()
    await until(() => Boolean(chatOnHub && terminalOnHub), 'chat and terminal opened over Hub')
    const initialChat = chatOnHub
    const initialTerminal = terminalOnHub
    const initialPty = terminalReady[0]
    await writeMarker('before-direct')

    gate.resolve()
    await until(
      () => peerId && initialChat.isClosed() && initialTerminal.isClosed(),
      'open chat and terminal handed off to WebRTC',
      35_000,
    )
    await until(() => runner.terminals.at(-1)?.id === initialPty.id, 'direct terminal requested the original PTY')
    await send(pane, prompts[1], `${runner.name} 回复 ${prompts[1]}`)
    assert.equal(chatOnHub, initialChat, 'chat command used WebRTC')
    await writeMarker('over-direct')
    const quotaRequests = []
    page.on('request', (request) => {
      if (request.url().includes('/providers/codex/quota?refresh=1')) quotaRequests.push(request.url())
    })
    await pane.getByRole('button', { name: '账号剩余额度 73%' }).click()
    await page.getByRole('button', { name: '刷新额度' }).click()
    await page.getByRole('dialog', { name: '账号额度' }).getByText('61%', { exact: true }).waitFor()
    assert.equal(quotaRequests.length, 0, 'quota refresh used WebRTC')
    await page.keyboard.press('Escape')
    await interrupt(async () => writeMarker('during-control-outage'))
    assert.equal(terminalReady.length, 1, 'terminal stayed off the HTTP/WS tunnel')

    blockOffers = true
    const dropped = await page.request.delete(`${url}${peerPath}/${peerId}`)
    assert.ok(dropped.ok(), `retiring the direct peer returned ${dropped.status()}`)
    await until(() => terminalReady.length > 1, 'terminal returned to Hub', 20_000)
    assert.equal(terminalReady.at(-1).id, initialPty.id)
    assert.equal(terminalReady.at(-1).pid, initialPty.pid)
    await until(() => readyChat && readyChat !== initialChat && !readyChat.isClosed(), 'chat returned to Hub', 20_000)
    await send(pane, prompts[2], `${runner.name} 回复 ${prompts[2]}`)
    assert.notEqual(chatOnHub, initialChat, 'chat command used the Hub tunnel after disconnect')
    await writeMarker('after-direct')
    const received = runner.sent.flatMap((message) =>
      message.type === 'startTurn' ? message.input.filter(({ type }) => type === 'text').map(({ text }) => text) : [],
    )
    for (const prompt of prompts) assert.equal(received.filter((text) => text === prompt).length, 1)
    assert.deepEqual(errors, [])
    console.log('WebRTC handoff, P2P chat and terminal, and Hub fallback passed.')
  } finally {
    gate.resolve()
    await context.close()
  }
}

async function verify() {
  let hub
  let browser
  try {
    await Promise.all(runners.map(startFixture))
    const specs = runners.map(({ id, name, token }) => ({ id, name, tokenHash: tokenHash(token) }))
    const runnersFile = path.join(base, 'runners.json')
    writeFileSync(runnersFile, JSON.stringify(specs.slice(1)))
    hub = await createHub(config, specs, 'local', undefined, undefined, new RunnerStore(runnersFile))
    const url = await hub.listen({ host: process.env.AIVEOS_BROWSER_HUB_HOST || '127.0.0.1', port: 0 })
    const hubUrl = url.replace('http:', 'ws:')
    function startBridge(runner) {
      runner.stop = connectRunner({
        hubUrl,
        runnerId: runner.id,
        token: runner.token,
        localUrl: runner.localUrl,
        serviceToken: runner.serviceToken,
      })
    }
    runners.forEach(startBridge)
    const auth = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    })
    assert.ok(auth.ok)
    const cookie = auth.headers.get('set-cookie').split(';')[0]
    const online = async (id) =>
      (await (await fetch(`${url}/api/runners`, { headers: { cookie } })).json()).data.find(
        (runner) => runner.id === id,
      ).online
    await until(async () => (await online('local')) && (await online('build')), 'both reverse links')

    browser = await chromium.launch({
      channel: process.env.AIVEOS_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
    })
    const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
    // This part observes native WS frames, including when the Runner is incapable of direct connections.
    await context.addInitScript(() => {
      Reflect.deleteProperty(window, 'RTCPeerConnection')
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    const errors = []
    const terminalReady = new Map()
    const terminalInputs = []
    const terminalOutput = new Map()
    const terminalExit = new Set()
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('websocket', (socket) => {
      const match = /^\/r\/([^/]+)\/ws\/terminal$/.exec(new URL(socket.url()).pathname)
      if (!match) return
      const [, id] = match
      socket.on('framesent', ({ payload }) => {
        const frame = JSON.parse(payload.toString())
        if (frame.type === 'input') terminalInputs.push({ runner: id, data: frame.data })
      })
      socket.on('framereceived', ({ payload }) => {
        const frame = JSON.parse(payload.toString())
        if (frame.type === 'ready') terminalReady.set(id, frame)
        if (frame.type === 'output' || frame.type === 'snapshot') {
          terminalOutput.set(id, (terminalOutput.get(id) ?? '') + frame.data)
        }
        if (frame.type === 'exit') terminalExit.add(id)
      })
    })
    await page.goto(`${url}/workbench?runner=local&thread=${threadId}`)
    await page.locator('#login-pin').fill(pin)
    await page.getByRole('button', { name: '连接', exact: true }).click()
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    const navigation = page.getByRole('navigation', { name: '工作区导航' })
    const panes = page.locator('.workbench-panes')
    const local = panes.getByRole('region', { name: '会话 · 本机 · 本机', exact: true })
    const build = panes.getByRole('region', { name: '会话 · 构建机 · 构建机', exact: true })
    await local.locator('textarea').waitFor()
    await local.getByRole('button', { name: '账号剩余额度 73%' }).waitFor()
    assert.equal(await local.getByRole('button', { name: /^选择模型 · Codex/ }).innerText(), 'Fixture model')
    assert.equal(new URL(page.url()).searchParams.get('thread'), threadId)
    await sidebar.getByRole('button', { name: '分屏打开 会话 · 构建机', exact: true }).click()
    await build.locator('textarea').waitFor()
    const left = await local.boundingBox()
    const right = await build.boundingBox()
    assert.ok(left && right && right.x >= left.x + left.width - 2, 'chat panes should be side by side')
    const second = await context.newPage()
    second.setDefaultTimeout(8000)
    await second.setViewportSize({ width: 390, height: 820 })
    await second.goto(url + '/r/local/')
    const row = second.locator('[data-session-id]')
    await row.waitFor()
    const localTab = page.getByRole('tab').filter({ hasText: '会话 · 本机' })
    await sidebar.getByText('会话 · 本机', { exact: true }).click({ button: 'right' })
    await page.getByRole('menuitemcheckbox', { name: '紫色' }).click()
    await row.locator('[data-session-color="purple"]').waitFor()
    await localTab.locator('[data-session-color="purple"]').waitFor()
    const inspector = page.getByRole('complementary', { name: '检查器' })
    const toggleInspector = page.getByRole('button', { name: '右侧检查器', exact: true })
    await toggleInspector.click()
    const recent = inspector.getByRole('region', { name: '最近 Agent' })
    const active = inspector.getByRole('region', { name: '活跃 Agent' })
    await recent.locator('[data-session-color="purple"]').waitFor()
    await sidebar.getByText('会话 · 本机', { exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '收藏', exact: true }).click()
    await navigation.getByRole('button', { name: '收藏', exact: true }).click()
    const favorites = sidebar.getByRole('region', { name: '收藏会话' })
    await favorites.locator('[data-session-color="purple"]').waitFor()
    event(runners[0], { kind: 'session.status', threadId, status: 'working' })
    await active.locator('[data-session-color="purple"]').waitFor()
    await page.getByText('搜索会话或输入命令', { exact: true }).click()
    const searchResult = page.getByRole('option').filter({ hasText: '会话 · 本机' })
    await searchResult.locator('[data-session-color="purple"]').waitFor()
    assert.equal(
      await page.getByRole('tab').filter({ hasText: '会话 · 构建机' }).locator('[data-session-color]').count(),
      0,
    )
    await second.reload()
    await row.locator('[data-session-color="purple"]').waitFor()
    await row.getByRole('button', { name: '更多操作' }).click()
    await second.getByRole('button', { name: '蓝色', exact: true }).click()
    await searchResult.locator('[data-session-color="blue"]').waitFor()
    await page.keyboard.press('Escape')
    await localTab.locator('[data-session-color="blue"]').waitFor()
    await active.locator('[data-session-color="blue"]').waitFor()
    await favorites.locator('[data-session-color="blue"]').waitFor()
    await active.getByText('会话 · 本机', { exact: true }).click({ button: 'right' })
    await page.getByRole('menuitemcheckbox', { name: '绿色' }).click()
    await favorites.locator('[data-session-color="green"]').waitFor()
    await row.locator('[data-session-color="green"]').waitFor()
    event(runners[0], { kind: 'session.status', threadId, status: 'idle' })
    await recent.locator('[data-session-color="green"]').waitFor()
    await navigation.getByRole('button', { name: '会话', exact: true }).click()
    await sidebar.locator('[data-session-color="green"]').first().waitFor()
    await localTab.click({ button: 'right' })
    await page.getByRole('menuitemcheckbox', { name: '清除颜色' }).click()
    await row.locator('[data-session-color]').waitFor({ state: 'detached' })
    await inspector.locator('[data-session-color]').waitFor({ state: 'detached' })
    await sidebar.locator('[data-session-color]').waitFor({ state: 'detached' })
    await toggleInspector.click()
    await second.close()
    await send(local, '本机输入', '本机 回复 本机输入')
    await send(build, '构建机输入', '构建机 回复 构建机输入')
    assert.equal(await build.getByText('本机 回复 本机输入').count(), 0)
    assert.equal(await local.getByText('构建机 回复 构建机输入').count(), 0)
    assert.deepEqual(
      runners.map((runner) => runner.sent.find(({ type }) => type === 'startTurn').threadId),
      [threadId, threadId],
    )

    for (const runner of runners) {
      event(runner, {
        kind: 'approval.requested',
        approval: {
          threadId,
          turnId: 'approval-turn',
          requestId,
          itemId: 'tool',
          type: 'command',
          title: `${runner.name} 审批`,
          availableDecisions: ['accept'],
        },
      })
    }
    await local.getByText('本机 审批').waitFor()
    await build.getByText('构建机 审批').waitFor()
    await toggleInspector.click()
    const approvalRow = inspector.getByRole('button', { name: /会话 · 本机.*等待授权/ })
    await approvalRow.waitFor()
    await localTab.click({ button: 'right' })
    await page.getByRole('menuitemcheckbox', { name: '橙色' }).click()
    await approvalRow.locator('[data-session-color="orange"]').waitFor()
    await localTab.click({ button: 'right' })
    await page.getByRole('menuitemcheckbox', { name: '清除颜色' }).click()
    await approvalRow.locator('[data-session-color]').waitFor({ state: 'detached' })
    await toggleInspector.click()
    await local.getByRole('button', { name: /允许/ }).click()
    await local.getByText('本机 审批').waitFor({ state: 'hidden' })
    assert.ok(await build.getByText('构建机 审批').isVisible())
    await build.getByRole('button', { name: /允许/ }).click()
    await build.getByText('构建机 审批').waitFor({ state: 'hidden' })

    await build.locator('textarea').fill('构建机草稿')
    runners[1].stop()
    await until(async () => !(await online('build')), 'build reverse link down')
    await build
      .getByText(/连接已断开|正在连接服务器|Runner 已离线/)
      .first()
      .waitFor()
    await send(local, '另一台断线时继续工作', '本机 回复 另一台断线时继续工作')
    assert.equal(await build.locator('textarea').inputValue(), '构建机草稿')
    await page.reload()
    await build.getByText('Runner 已离线', { exact: true }).waitFor()
    assert.equal(await panes.locator('.workbench-pane[data-pane=agent]:visible').count(), 2)
    startBridge(runners[1])
    await until(() => online('build'), 'build reverse link restored')
    await build.locator('textarea').waitFor({ timeout: 25_000 })
    await send(build, '恢复后继续', '构建机 回复 恢复后继续')
    const localFile = panes.getByRole('region', { name: 'same.txt · 本机', exact: true })
    const buildFile = panes.getByRole('region', { name: 'same.txt · 构建机', exact: true })
    const files = sidebar.getByRole('tree', { name: '工作区文件' })
    async function openFileAlongside() {
      const row = files.getByRole('treeitem', { name: 'same.txt', exact: true })
      await row.hover()
      await row.getByRole('button', { name: '分屏打开 same.txt', exact: true }).click()
    }
    await local.locator('textarea').click()
    await navigation.getByRole('button', { name: '文件', exact: true }).click()
    await openFileAlongside()
    await localFile.getByText('本机 文件内容', { exact: true }).waitFor()
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === '/r/build/api/files' && response.ok()),
      build.locator('textarea').click(),
    ])
    await openFileAlongside()
    await buildFile.getByText('构建机 文件内容', { exact: true }).waitFor()
    await localFile.getByRole('button', { name: '编辑文件' }).click()
    await localFile.getByRole('textbox', { name: '文件内容' }).fill('本机已编辑')
    await localFile.getByRole('button', { name: '保存文件' }).click()
    await localFile.getByText('本机已编辑', { exact: true }).waitFor()
    assert.deepEqual(
      runners.map((runner) => readFileSync(runner.file, 'utf8')),
      ['本机已编辑', '构建机 文件内容'],
    )
    await localFile.getByText('本机已编辑', { exact: true }).click()
    const terminalToggle = page.getByRole('button', { name: '终端抽屉', exact: true })
    await terminalToggle.click()
    const terminal = page.getByRole('region', { name: '终端面板' })
    const terminalWorkspace = terminal.getByRole('button', { name: '终端工作区' })
    const followPane = terminal.getByRole('button', { name: '跟随分屏' })
    const input = terminal.locator('.xterm:visible .xterm-helper-textarea')
    async function waitForTerminal(runner) {
      await until(async () => terminalReady.has(runner.id), `${runner.id} native PTY ready`)
      const ready = terminalReady.get(runner.id)
      assert.equal(path.relative(path.join(base, runner.id), ready.cwd), '')
      assert.ok(ready.pid > 0)
      return ready
    }
    async function readNativeMarker(runner) {
      const previous = terminalOutput.get(runner.id)?.length ?? 0
      await input.focus()
      await page.keyboard.type(`${readMarker} ${runner.markerFile}`)
      await page.keyboard.press('Enter')
      await until(
        async () => terminalOutput.get(runner.id)?.slice(previous).includes(runner.marker),
        `${runner.id} native PTY reads its marker`,
      )
      assert.ok(
        runners.every((other) => other.id === runner.id || !terminalOutput.get(other.id)?.includes(runner.marker)),
      )
    }
    const localReady = await waitForTerminal(runners[0])
    assert.equal(await followPane.getAttribute('aria-pressed'), 'true')
    await buildFile.getByText('构建机 文件内容').click()
    const buildReady = await waitForTerminal(runners[1])
    assert.notEqual(localReady.pid, buildReady.pid)
    await readNativeMarker(runners[1])
    await localFile.getByText('本机已编辑', { exact: true }).click()
    await readNativeMarker(runners[0])
    assert.deepEqual(
      runners.map(({ terminals }) => terminals),
      [[{ cwd, id: null }], [{ cwd, id: null }]],
    )
    await followPane.click()
    await buildFile.getByText('构建机 文件内容').click()
    const switchTerminal = terminal.getByRole('button', { name: '切换到当前会话的终端', exact: true })
    const confirmPinned = terminal.getByRole('button', { name: '继续使用固定终端', exact: true })
    await confirmPinned.waitFor()
    const previousInput = terminalInputs.length
    await input.evaluate((textarea) => textarea.focus())
    await page.keyboard.press('x')
    await confirmPinned.click()
    await readNativeMarker(runners[0])
    const afterConfirmation = terminalInputs.slice(previousInput)
    assert.ok(afterConfirmation.length > 0)
    assert.ok(afterConfirmation.every(({ runner }) => runner === 'local'))
    const typed = afterConfirmation
      .map(({ data }) => data)
      .join('')
      .replaceAll('\x1b[I', '')
      .replaceAll('\x1b[O', '')
    assert.equal(typed, `${readMarker} ${runners[0].markerFile}\r`)

    await localFile.getByText('本机已编辑', { exact: true }).click()
    await buildFile.getByText('构建机 文件内容').click()
    await switchTerminal.click()
    await readNativeMarker(runners[1])

    await terminalToggle.click()
    await terminal.waitFor({ state: 'hidden' })
    await page.reload()
    await buildFile.getByText('构建机 文件内容').waitFor()
    terminalReady.clear()
    await terminalToggle.click()
    const attachedBuild = await waitForTerminal(runners[1])
    assert.ok(attachedBuild.attached)
    assert.equal(attachedBuild.id, buildReady.id)
    assert.equal(attachedBuild.pid, buildReady.pid)

    for (const runner of [...runners].reverse()) {
      await input.focus()
      await page.keyboard.type('exit')
      await page.keyboard.press('Enter')
      await until(async () => terminalExit.has(runner.id), `${runner.id} native PTY exited`)
      if (runner.id === 'build') {
        await terminalWorkspace.click()
        await page.getByRole('menuitem', { name: /^本机/ }).click()
        const attachedLocal = await waitForTerminal(runners[0])
        assert.ok(attachedLocal.attached)
        assert.equal(attachedLocal.id, localReady.id)
        assert.equal(attachedLocal.pid, localReady.pid)
        await confirmPinned.click()
      }
    }
    const mobile = await context.newPage()
    await mobile.setViewportSize({ width: 390, height: 820 })
    mobile.setDefaultTimeout(15_000)
    mobile.on('pageerror', (error) => errors.push(error.message))
    await mobile.goto(`${url}/workbench?runner=build&thread=${threadId}`, { waitUntil: 'commit' })
    await mobile.waitForURL(`**/r/build/chat/${threadId}`)
    await mobile.getByText('构建机 回复 恢复后继续', { exact: true }).waitFor()
    await mobile.getByRole('button', { name: '返回', exact: true }).click()
    const currentRunner = mobile.getByRole('combobox', { name: /^执行机器：构建机/ })
    const bootRequests = []
    mobile.on('request', (request) => {
      if (request.isNavigationRequest() || request.url().endsWith('/api/auth/me')) bootRequests.push(request.url())
    })
    await mobile.route('**/r/*/api/**', async (route) => {
      await delay(200)
      await route.continue()
    })
    runners[0].stop()
    await until(async () => !(await online('local')), 'target offline before switching')
    await currentRunner.click()
    await mobile.getByRole('option', { name: /^本机/ }).click()
    await mobile.waitForURL('**/r/local/')
    await mobile.getByText('执行机暂时无响应，正在重试…').waitFor()
    assert.equal(await mobile.getByText('还没有会话').count(), 0)
    startBridge(runners[0])
    await mobile.getByText('会话 · 本机', { exact: true }).waitFor()
    assert.equal(await mobile.getByText('会话 · 构建机', { exact: true }).count(), 0)

    const timings = []
    for (const runner of [...runners, ...runners, ...runners].reverse()) {
      await mobile.locator('#runner-select').click()
      const start = Date.now()
      await mobile.getByRole('option', { name: new RegExp('^' + runner.name) }).click()
      await mobile.waitForURL('**/r/' + runner.id + '/')
      await mobile.getByText('会话 · ' + runner.name, { exact: true }).waitFor()
      timings.push(Date.now() - start)
    }
    console.log('Mobile runner switch to visible list (ms)', timings)
    await mobile.goBack()
    await mobile.getByText('会话 · 构建机', { exact: true }).waitFor()
    await mobile.goForward()
    await mobile.getByText('会话 · 本机', { exact: true }).waitFor()
    assert.deepEqual(bootRequests, [])

    await mobile.close()
    const direct = await browser.newContext({
      viewport: { width: 390, height: 820 },
      storageState: await context.storageState(),
      serviceWorkers: 'block',
    })
    try {
      const phone = await direct.newPage()
      phone.setDefaultTimeout(20_000)
      phone.on('pageerror', (error) => errors.push(error.message))
      const offers = []
      phone.on('request', (request) => {
        if (request.url().endsWith('/api/workbench/peer')) offers.push(request.url())
      })
      await phone.goto(url + '/r/local/')
      for (const runner of [...runners, ...runners]) {
        await phone.getByText('会话 · ' + runner.name, { exact: true }).click()
        await phone.waitForURL('**/r/' + runner.id + '/chat/' + threadId)
        await phone.getByText(runner.name + ' 回复 ' + runner.name + '输入', { exact: true }).waitFor()
        await phone.getByRole('button', { name: '返回', exact: true }).click()
        await phone.locator('#runner-select').click()
        await phone
          .getByRole('option', { name: new RegExp('^' + runner.name) })
          .getByText('P2P')
          .waitFor()
        const other = runners.find((item) => item !== runner)
        await phone.getByRole('option', { name: new RegExp('^' + other.name) }).click()
        await phone.waitForURL('**/r/' + other.id + '/')
      }
      assert.equal(offers.length, 2, 'returning to a runner reused the direct connection')
    } finally {
      await direct.close()
    }
    await page.goto(`${url}/settings`)
    await page.getByRole('tab', { name: '执行机器', exact: true }).click()
    const buildSwitch = page.getByRole('switch', { name: '在工作台启用 构建机' })
    const localSwitch = page.getByRole('switch', { name: '在工作台启用 本机' })
    await until(() => runners[1].sockets.size > 0, 'build workbench connected before switching off')
    await buildSwitch.click()
    await until(async () => (await buildSwitch.getAttribute('aria-checked')) === 'false', 'build switch off')
    await until(() => runners[1].sockets.size === 0, 'build workbench disconnected')
    assert.equal(await sidebar.getByText('构建机', { exact: true }).count(), 0)
    const buildStatus = buildSwitch.locator('..').getByRole('img', { name: '在线', exact: true })
    await buildStatus.hover()
    await page.getByRole('tooltip', { name: '在线', exact: true }).waitFor()

    const buildTraffic = []
    const recordBuildTraffic = (requestUrl) => {
      const request = new URL(requestUrl)
      if (/^\/r\/build\/(?:api\/|ws)/.test(request.pathname)) buildTraffic.push(request.pathname)
    }
    page.on('request', (request) => recordBuildTraffic(request.url()))
    page.on('websocket', (socket) => recordBuildTraffic(socket.url()))
    const disabledLink = await context.newPage()
    await disabledLink.setViewportSize({ width: 390, height: 820 })
    disabledLink.on('request', (request) => recordBuildTraffic(request.url()))
    disabledLink.on('websocket', (socket) => recordBuildTraffic(socket.url()))
    await disabledLink.goto(`${url}/r/build/chat/${threadId}`)
    await disabledLink.waitForURL('**/r/local/')
    await disabledLink.getByText('会话 · 本机', { exact: true }).waitFor()
    await delay(5_200)
    assert.deepEqual(buildTraffic, [])
    assert.equal(runners[1].sockets.size, 0)
    await disabledLink.close()

    const machineSettings = page.getByRole('region', { name: '执行机器', exact: true })
    assert.equal(await machineSettings.getByRole('button', { name: '检查更新' }).count(), 0)
    await page.getByRole('tab', { name: '更新', exact: true }).click()
    assert.deepEqual(buildTraffic, [])
    await page.getByRole('button', { name: '批量更新', exact: true }).click()
    const updater = page.getByRole('dialog', { name: '更新执行机' })
    const buildUpdate = updater.getByRole('listitem').filter({ has: page.getByText('构建机', { exact: true }) })
    await buildUpdate.getByText('不支持在线更新', { exact: true }).waitFor()
    assert.deepEqual(buildTraffic, ['/r/build/api/system/update'])
    await page.keyboard.press('Escape')

    await page.getByRole('tab', { name: '执行机器', exact: true }).click()
    await localSwitch.click()
    await until(() => runners[0].sockets.size === 0, 'local workbench disconnected')
    runners[1].updatesSupported = true
    await page.goto(`${url}/workbench?runner=build&thread=${threadId}`)
    await page.getByRole('heading', { name: '工作台没有已启用的执行机' }).waitFor()
    await page.getByRole('button', { name: '管理执行机' }).click()
    await page.getByRole('button', { name: '返回设置' }).click()
    await page.locator('[data-settings-section="updates"]').click()
    await page.getByRole('button', { name: '批量更新' }).click()
    await buildUpdate.getByText('空闲', { exact: true }).waitFor()
    await updater.getByRole('button', { name: '重新检查', exact: true }).click()
    await updater.getByRole('button', { name: '更新所选 (1)', exact: true }).click()
    const confirmation = page.getByRole('dialog', { name: '确认更新所选 Runner', exact: true })
    await confirmation.getByText('构建机', { exact: true }).waitFor()
    await confirmation.getByRole('button', { name: '确认更新', exact: true }).click()
    await buildUpdate.getByText('更新成功', { exact: true }).waitFor()
    assert.equal(runners[1].sockets.size, 0)
    assert.ok(buildTraffic.every((pathname) => pathname === '/r/build/api/system/update'))
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '返回设置' }).click()
    await page.locator('[data-settings-section="runners"]').click()
    await buildStatus.waitFor()
    await buildSwitch.click()
    await until(() => runners[1].sockets.size > 0, 'build workbench reconnected after switching on')
    assert.equal(runners[0].sockets.size, 0)
    assert.deepEqual(errors, [])
    await context.close()
    await verifyPeerHandoff(browser, url, runners[1], async (check) => {
      const runner = runners[1]
      const controls = [...hub.websocketServer.clients].filter((socket) => socket.protocol === 'aiveos-runner-v1')
      assert.ok(controls.length)
      const block = (request, socket) => {
        if (request.url === '/runner/connect' && request.headers['x-runner-id'] === runner.id) socket.destroy()
      }
      hub.server.prependListener('upgrade', block)
      try {
        for (const socket of controls) socket.terminate()
        await until(async () => !(await online(runner.id)), 'Runner control link offline')
        await delay(5500)
        await check()
      } finally {
        hub.server.off('upgrade', block)
      }
      await until(() => online(runner.id), 'control link recovered', 15_000)
      await delay(250)
      console.log('Direct terminal survived loss and recovery of the Runner control link.')
    })
  } finally {
    await browser?.close()
    for (const runner of runners) runner.stop?.()
    await hub?.close()
    await Promise.all(runners.map(({ app }) => app?.close()))
    const tempRoot = path.resolve(os.tmpdir())
    const relative = path.relative(tempRoot, path.resolve(base))
    assert.match(relative, /^aiveos-browser-hub-[^\\/]+$/)
    rmSync(base, { force: true, recursive: true })
  }
}

try {
  await verify()
  writeSync(
    1,
    'Production browser, Hub login, chat, approvals, reconnect, scoped files, PTYs, mobile layout and Runner workbench preferences passed.\n',
  )
  process.exitCode = 0
} catch (error) {
  writeSync(2, `${error.stack ?? error}\n`)
  process.exitCode = 1
}

// ConPTY can retain native handles after both shells have exited and all services have closed.
if (process.platform === 'win32') process.exit(process.exitCode)
