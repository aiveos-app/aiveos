import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import {
  NOW,
  ROOT,
  THREAD,
  TURN,
  BUILD_ROOT,
  BUILD_THREAD,
  CHECKOUT_PREVIEW,
  INTRO,
  RESULT,
  SOURCE,
  DIFF,
  providers,
  sessions,
  buildSession,
  buildTurns,
  approval,
  steps,
  command,
  agentProfiles,
} from './fixtures.mjs'

const runners = [
  { id: 'demo-studio', name: '工作站', root: ROOT, project: 'Aurora Shop', branch: 'demo/cart-fix' },
  { id: 'demo-build', name: '构建机', root: BUILD_ROOT, project: 'Aurora Build', branch: 'main' },
]

function requestScope(raw) {
  const url = new URL(raw, 'http://demo.invalid')
  const [, id, suffix] = /^\/r\/([^/]+)(\/.*|$)/.exec(url.pathname) ?? []
  return {
    url,
    runner: id ? runners.find((item) => item.id === id) : runners[0],
    route: id ? suffix || '/' : url.pathname,
  }
}

const files = new Map([
  [
    ROOT,
    [
      { name: 'assets', path: `${ROOT}/assets`, type: 'dir' },
      { name: 'src', path: `${ROOT}/src`, type: 'dir' },
    ],
  ],
  [`${ROOT}/assets`, [{ name: 'empty-cart.webp', path: CHECKOUT_PREVIEW, type: 'file' }]],
  [
    `${ROOT}/src`,
    [
      { name: 'cart.ts', path: `${ROOT}/src/cart.ts`, type: 'file' },
      { name: 'cart.test.ts', path: `${ROOT}/src/cart.test.ts`, type: 'file' },
    ],
  ],
  [BUILD_ROOT, []],
])

// This server has no agent, credentials, shell or workspace access. Unknown API
// calls fail closed; static reads can only reach this run's temporary Vite build.
export async function startMock(buildDir, { port = 0, manual = false } = {}) {
  const preview = await readFile(new URL('./empty-cart.webp', import.meta.url))
  const faults = []
  const clients = new Set()
  const timers = new Set()
  let phase = 'idle'
  let prompt = ''
  let streamed = ''
  const message = (id, role, text) => ({ kind: 'message', id, role, text })
  const event = (kind, data = {}) => ({ kind, threadId: THREAD, turnId: TURN, ...data })
  const sendEvent = (client, event) => {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: 'event', event }))
  }
  const emit = (e) => {
    for (const client of clients) {
      sendEvent(client, e)
    }
  }
  const later = (fn, ms) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      fn()
    }, ms)
    timers.add(timer)
  }
  const plan = (completed) =>
    steps.map((step, i) => ({ step, status: i < completed ? 'completed' : i === completed ? 'inProgress' : 'pending' }))
  const items = () => [
    ...(prompt ? [message('demo-user', 'user', prompt)] : []),
    ...(streamed ? [message('demo-intro', 'assistant', streamed)] : []),
    ...(phase === 'done' ? [command, message('demo-result', 'assistant', RESULT)] : []),
    ...(phase === 'interrupted' ? [message('demo-refused', 'assistant', '已取消测试命令，未执行任何操作。')] : []),
  ]
  const status = () => (phase === 'approval' ? 'waitingApproval' : phase === 'working' ? 'working' : 'idle')
  const summary = () => ({ ...sessions[0], status: status(), needsAttention: phase === 'approval' })
  const snapshot = () => ({
    session: summary(),
    turns: prompt
      ? [
          {
            id: TURN,
            status: phase === 'done' ? 'completed' : phase === 'interrupted' ? 'interrupted' : 'inProgress',
            items: items(),
          },
        ]
      : [],
  })
  const control = {
    faults,
    get phase() {
      return phase
    },
    delta(text) {
      streamed += text
      emit(event('delta', { itemId: 'demo-intro', channel: 'text', text }))
    },
    approve() {
      phase = 'approval'
      emit(event('item.completed', { item: message('demo-intro', 'assistant', INTRO) }))
      emit(event('plan.updated', { plan: plan(2) }))
      emit(event('session.status', { status: status() }))
      emit({ kind: 'approval.requested', approval })
    },
    complete() {
      phase = 'done'
      emit(event('approval.resolved', { requestId: approval.requestId }))
      emit(event('item.completed', { item: command }))
      emit(event('diff.updated', { diff: DIFF }))
      emit(event('plan.updated', { plan: plan(3) }))
      emit(event('item.completed', { item: message('demo-result', 'assistant', RESULT) }))
      emit(event('turn.completed', { status: 'completed', at: NOW }))
      emit(event('session.status', { status: 'idle' }))
    },
  }
  const server = createServer(async (req, res) => {
    const { url, runner, route } = requestScope(req.url)
    const reply = (body, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (!runner) return reply({ error: 'runner_not_found' }, 404)
    const build = runner.id === 'demo-build'
    if (route.startsWith('/api/')) {
      const runnerSessions = build ? [buildSession] : [summary(), ...sessions.slice(1)]
      const sessionRoute = /^\/api\/sessions\/([^/]+)(\/open)?$/.exec(route)
      if (sessionRoute && (sessionRoute[2] ? req.method === 'POST' : req.method === 'GET')) {
        const session = runnerSessions.find((entry) => entry.id === sessionRoute[1])
        if (!session) return reply({ error: 'session_not_found' }, 404)
        if (sessionRoute[2]) return reply(session)
        if (session.id === BUILD_THREAD) return reply({ session, turns: buildTurns })
        return reply(session.id === THREAD ? snapshot() : { session, turns: [] })
      }
      if (req.method !== 'GET') {
        faults.push(`Unsupported mock API: ${req.method} ${route}`)
        return reply({ error: 'demo_only', message: '演示不执行此操作。' }, 404)
      }
      if (route === '/api/auth/mode') return reply({ authDisabled: false })
      if (route === '/api/auth/me') return reply({ authenticated: true })
      if (route === '/api/hub') return reply({ mode: 'hub' })
      if (route === '/api/runners')
        return reply({
          default: 'demo-studio',
          data: runners.map(({ id, name }) => ({ id, name, online: true, lastSeen: NOW })),
        })
      if (route === '/api/system/update')
        return reply({
          scope: 'runner',
          role: 'runner',
          sharedInstall: false,
          supported: false,
          manager: 'unknown',
          reason: 'update_not_supported',
          manualCommand: null,
          channel: 'stable',
          current: { serverVersion: '0.1.64', webVersion: '0.1.64', commit: null, dirty: false, channel: 'stable' },
          latest: null,
          updateAvailable: false,
          checking: false,
          feedError: null,
          job: null,
          logTail: null,
        })
      if (route === '/api/health')
        return reply({
          ok: true,
          uptime: 18420,
          build: { version: '0.1.64', commit: null, dirty: false, builtAt: NOW },
          buildOnDisk: null,
          providers: providers.map((provider) => ({ id: provider.id, ready: true })),
          roots: [runner.root],
          terminal: { enabled: true },
        })
      if (route === '/api/agents') return reply({ data: [] })
      if (route === '/api/agent-profiles') return reply(agentProfiles)
      if (route === '/api/codex/global')
        return reply({ codexHome: '/demo/.codex', entries: [], warnings: [], memoryEnabled: true })
      if (route === '/api/projects')
        return reply({
          data: [
            {
              id: runnerSessions[0].projectId,
              name: runner.project,
              path: runner.root,
              isGitRepo: true,
              gitBranch: runner.branch,
            },
          ],
          defaultCwd: runner.root,
        })
      if (route === '/api/providers') return reply({ default: 'codex', data: providers })
      if (/^\/api\/providers\/[^/]+\/models$/.test(route)) {
        const provider = providers.find((p) => route.includes(`/${p.id}/`))
        return reply({
          data: provider
            ? [
                {
                  id: provider.model,
                  displayName: provider.model,
                  efforts: ['low', 'medium', 'high'],
                  defaultEffort: 'medium',
                },
              ]
            : [],
        })
      }
      if (route === '/api/features') return reply({ terminal: true, terminalReason: null, terminalShells: [] })
      if (route === '/api/sessions') {
        const filter = url.searchParams.get('provider')
        const search = url.searchParams.get('search') ?? ''
        return reply({
          data: runnerSessions.filter(
            (s) => (!filter || filter === 'all' || s.provider === filter) && s.title.includes(search),
          ),
        })
      }
      if (route === '/api/files') {
        const directory = url.searchParams.get('path') ?? runner.root
        const isInWorkspace = directory === runner.root || directory.startsWith(`${runner.root}/`)
        return reply({ path: directory, data: isInWorkspace ? (files.get(directory) ?? []) : [] })
      }
      if (route === '/api/files/locations') return reply({ data: [runner.root] })
      if (route === '/api/files/diff') return reply({ diff: !build && phase === 'done' ? DIFF : '' })
      if (!build && route === '/api/files/image' && url.searchParams.get('path') === CHECKOUT_PREVIEW) {
        res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-store' })
        return res.end(preview)
      }
      if (
        !build &&
        route === '/api/files/content' &&
        req.method === 'GET' &&
        url.searchParams.get('path') === `${ROOT}/src/cart.ts`
      ) {
        return reply({
          path: `${ROOT}/src/cart.ts`,
          text: SOURCE,
          bytes: Buffer.byteLength(SOURCE),
          truncated: false,
          rev: 'demo-revision',
        })
      }
      faults.push(`Unsupported mock API: ${req.method} ${route}`)
      return reply({ error: 'demo_only', message: '演示仅开放录制流程，其他操作不连接真实服务。' }, 404)
    }
    const relative =
      route === '/sw.js'
        ? 'sw.js'
        : route.startsWith('/assets/') || /^\/(?:icon-192.png|favicon.png|manifest.webmanifest)$/.test(route)
          ? route.slice(1)
          : 'index.html'
    const file = path.resolve(buildDir, relative)
    if (!file.startsWith(`${path.resolve(buildDir)}${path.sep}`)) {
      res.writeHead(403)
      return res.end()
    }
    try {
      const types = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.png': 'image/png',
        '.webmanifest': 'application/manifest+json',
      }
      const body = await readFile(file)
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' })
      res.end(body)
    } catch {
      res.writeHead(404)
      res.end()
    }
  })
  const ws = new WebSocketServer({ server })
  ws.on('connection', (client, req) => {
    const { runner, route } = requestScope(req.url)
    if (!runner || (route !== '/ws' && route !== '/ws/terminal')) {
      faults.push('Unsupported mock WebSocket')
      return client.close()
    }
    const build = runner.id === 'demo-build'
    if (route === '/ws/terminal') {
      client.send(
        JSON.stringify({ type: 'ready', id: `${runner.id}-terminal`, shell: 'bash', cwd: runner.root, attached: true }),
      )
      const output = build
        ? '$ npm run analyze\r\n\r\n正在比较 2 份构建报告…\r\n'
        : phase === 'done'
          ? [`$ ${approval.detail}`, '', command.output, '', '$ '].join('\n').replaceAll('\n', '\r\n')
          : '$ '
      client.send(JSON.stringify({ type: 'output', data: output }))
      return // Deliberately never interprets or executes terminal input.
    }
    if (!build) {
      clients.add(client)
      client.on('close', () => clients.delete(client))
    }
    const pendingApprovalIds = !build && phase === 'approval' ? [approval.requestId] : []
    client.send(JSON.stringify({ type: 'hello', subscribed: [], pendingApprovalIds }))
    if (pendingApprovalIds.length) sendEvent(client, { kind: 'approval.requested', approval })
    client.on('message', (raw) => {
      const msg = JSON.parse(String(raw))
      if (msg.type === 'ping') return client.send(JSON.stringify({ type: 'pong' }))
      if (msg.clientRequestId) client.send(JSON.stringify({ type: 'ack', requestId: msg.clientRequestId, ok: true }))
      if (build) return
      if (msg.type === 'subscribe' && msg.threadId === THREAD && phase !== 'idle') {
        sendEvent(client, event('session.status', { status: status() }))
        sendEvent(client, event('plan.updated', { plan: plan(phase === 'done' ? 3 : phase === 'approval' ? 2 : 0) }))
        if (phase === 'approval') sendEvent(client, { kind: 'approval.requested', approval })
        if (phase === 'done') sendEvent(client, event('diff.updated', { diff: DIFF }))
      }
      if (msg.type === 'startTurn' && msg.threadId === THREAD && phase !== 'working' && phase !== 'approval') {
        prompt = msg.input
          .filter((i) => i.type === 'text')
          .map((i) => i.text)
          .join('\n')
        streamed = ''
        phase = 'working'
        emit(event('turn.started'))
        emit(event('session.status', { status: status() }))
        emit(event('item.completed', { item: message('demo-user', 'user', prompt) }))
        emit(event('item.started', { item: message('demo-intro', 'assistant', '') }))
        emit(event('plan.updated', { plan: plan(0) }))
        if (!manual) {
          Array.from(INTRO).forEach((c, i) => {
            later(() => control.delta(c), 500 + i * 45)
          })
          later(() => control.approve(), 500 + INTRO.length * 45)
        }
      }
      if (msg.type === 'answerApproval' && msg.requestId === approval.requestId && phase === 'approval') {
        if (msg.decision === 'accept') control.complete()
        else {
          phase = 'interrupted'
          emit(event('approval.resolved', { requestId: approval.requestId }))
          emit(
            event('item.completed', {
              item: message('demo-refused', 'assistant', '已取消测试命令，未执行任何操作。'),
            }),
          )
          emit(event('turn.completed', { status: 'interrupted', at: NOW }))
          emit(event('session.status', { status: 'idle' }))
        }
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return {
    ...control,
    get phase() {
      return phase
    },
    origin: `http://127.0.0.1:${server.address().port}`,
    async close() {
      for (const timer of timers) clearTimeout(timer)
      for (const client of ws.clients) client.terminate()
      ws.close()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
