import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent, AgentInput, SessionSummary, Transcript } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { registry } from '../providers/registry.js'
import type { AgentProvider, CreateSessionOptions, TurnOptions } from '../providers/types.js'
import { BotStore } from './botStore.js'
import { BotGrantStore } from './grantStore.js'
import { configureBotMcpUplink, registerBotMcpRelayRoutes } from './hubMcpRelay.js'
import { BotLiveMirror, paginateBotSessions } from './mirror.js'
import { BotPeerRuntime } from './peerRuntime.js'
import { compactTranscriptForBot, createIsolatedBotSession, registerBotPeerRoutes } from './peerRoutes.js'
import { registerBotRoutes } from './routes.js'
import { LocalBotTransport } from './transport.js'

class ToolFakeProvider extends EventEmitter implements AgentProvider {
  readonly id: string
  readonly displayName: string
  sessions = new Map<string, SessionSummary>()
  transcripts = new Map<string, Transcript>()
  steers: { threadId: string; turnId: string; text: string }[] = []
  interrupts: { threadId: string; turnId: string }[] = []
  createdOpts: CreateSessionOptions[] = []
  startedTurns: { id: string; opts?: TurnOptions }[] = []

  constructor(id = 'fake-mcp-tools') {
    super()
    this.id = id
    this.displayName = id
  }

  async start() {}
  async stop() {}
  subscribe(listener: (event: AgentEvent) => void) {
    this.on('event', listener)
    return () => {
      this.off('event', listener)
    }
  }
  async probe() {
    return { id: this.id, displayName: this.displayName, available: true, authenticated: true }
  }
  async listModels() {
    return [
      {
        id: 'fake-model-pro',
        displayName: 'Fake Model Pro',
        defaultEffort: 'medium',
        efforts: ['low', 'medium', 'high'],
        contextWindow: 200000,
      },
    ]
  }
  async listProjects() {
    return []
  }
  async listSessions() {
    return [...this.sessions.values()]
  }
  async getSession(id: string) {
    return this.sessions.get(id) ?? null
  }
  async getTranscript(id: string) {
    return this.transcripts.get(id) ?? null
  }
  async createSession(opts: CreateSessionOptions) {
    this.createdOpts.push(opts)
    const id = `created_${this.sessions.size + 1}`
    const summary: SessionSummary = {
      id,
      provider: this.id,
      title: 'Created Session',
      preview: '',
      cwd: opts.cwd,
      status: 'idle',
      needsAttention: false,
      updatedAt: Date.now(),
      createdAt: Date.now(),
      ...(opts.sandbox ? { sandbox: opts.sandbox } : {}),
      ...(opts.approvalPolicy ? { approvalPolicy: opts.approvalPolicy } : {}),
    }
    this.sessions.set(id, summary)
    this.transcripts.set(id, { session: summary, turns: [] })
    return summary
  }
  async resumeSession(id: string) {
    return this.sessions.get(id) ?? null
  }
  async renameSession() {}
  async archiveSession() {}
  async deleteSession(id: string) {
    this.sessions.delete(id)
  }
  async startTurn(id: string, _input: AgentInput[], opts?: TurnOptions) {
    this.startedTurns.push({ id, opts })
    return { turnId: `turn_${id}` }
  }
  async steer(threadId: string, turnId: string, input: AgentInput[]) {
    const text = input.find((p) => p.type === 'text')?.text ?? ''
    this.steers.push({ threadId, turnId, text })
  }
  async interrupt(threadId: string, turnId: string) {
    this.interrupts.push({ threadId, turnId })
  }
  async answerApproval() {}
}

describe('Bot MCP full toolchain & compatibility', () => {
  const dirs: string[] = []
  afterEach(() => {
    configureBotMcpUplink(undefined)
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('preserves tool, error, plan, webSearch, retry, compaction, agentSwitch, fileChange diff, and turn.error', () => {
    const session: SessionSummary = {
      id: 'sess-rich',
      provider: 'claude',
      title: 'Rich Transcript',
      preview: '',
      cwd: process.cwd(),
      status: 'error',
      needsAttention: false,
      updatedAt: 100,
      createdAt: 100,
    }
    const transcript: Transcript = {
      session,
      turns: [
        {
          id: 't-rich',
          status: 'failed',
          items: [
            { kind: 'agentSwitch', id: 'as1', from: { provider: 'codex' }, to: { provider: 'claude' } },
            { kind: 'message', id: 'u1', role: 'user', text: 'check bug', images: ['img1.png', 'img2.png'] },
            { kind: 'plan', id: 'p1', text: '1. Inspect file\n2. Fix bug' },
            {
              kind: 'tool',
              id: 'tl1',
              name: 'read_file',
              title: 'Read auth.ts',
              status: 'done',
              input: { path: 'src/auth.ts' },
              output: 'export function login() {}',
            },
            {
              kind: 'fileChange',
              id: 'fc1',
              status: 'done',
              changes: [{ path: 'src/auth.ts', kind: 'update', diff: '@@ -1 +1 @@\n-old\n+new' }],
            },
            {
              kind: 'mcpTool',
              id: 'm1',
              server: 'aiveos-bot',
              tool: 'list_sessions',
              status: 'done',
              result: { count: 2 },
            },
            { kind: 'webSearch', id: 'ws1', query: 'fastify mcp', status: 'done', output: 'docs found' },
            { kind: 'retry', id: 'r1', attempts: [{ attempt: 1, message: '429 retry' }] },
            { kind: 'compaction', id: 'c1', status: 'done', trigger: 'auto', preTokens: 90000, postTokens: 12000 },
            { kind: 'error', id: 'e1', message: 'API overloaded' },
          ],
        },
      ],
    }

    const summary = compactTranscriptForBot('runner-1', transcript, 3, 12000)
    expect(summary.turns).toHaveLength(1)
    expect(summary.turns[0].error).toBe('API overloaded')
    const byKind = new Map(summary.turns[0].items.map((item) => [item.kind, item]))
    expect(byKind.get('agentSwitch')?.text).toBe('codex -> claude')
    expect(byKind.get('message')?.imagesCount).toBe(2)
    expect(byKind.get('plan')?.text).toContain('Inspect file')
    expect(byKind.get('tool')?.name).toBe('read_file')
    expect(byKind.get('tool')?.input).toContain('src/auth.ts')
    expect(byKind.get('tool')?.text).toContain('login()')
    expect(byKind.get('fileChange')?.diff).toContain('+new')
    expect(byKind.get('mcpTool')?.name).toBe('aiveos-bot.list_sessions')
    expect(byKind.get('mcpTool')?.text).toContain('"count":2')
    expect(byKind.get('webSearch')?.query).toBe('fastify mcp')
    expect(byKind.get('retry')?.attempts).toBe(1)
    expect(byKind.get('compaction')?.text).toContain('trigger=auto')
    expect(byKind.get('error')?.error).toBe('API overloaded')
  })

  it('exposes all 10 MCP tools, resources, steer, interrupt, git inspection, and project-scoped create_session', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-bot-tools-'))
    dirs.push(tmp)
    const repoDir = path.join(tmp, 'repo')
    fs.mkdirSync(repoDir, { recursive: true })
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'bot@example.com'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Bot Test'], { cwd: repoDir, stdio: 'ignore' })
    fs.writeFileSync(path.join(repoDir, 'hello.txt'), 'line1\n', 'utf8')
    execFileSync('git', ['add', 'hello.txt'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })
    fs.writeFileSync(path.join(repoDir, 'hello.txt'), 'line1\nline2\n', 'utf8')

    const provider = new ToolFakeProvider(`fake-tools-${Date.now()}`)
    const session: SessionSummary = {
      id: 'sess-repo',
      provider: provider.id,
      title: 'Repo Work',
      preview: '',
      cwd: repoDir,
      status: 'working',
      needsAttention: false,
      updatedAt: Date.now(),
      createdAt: Date.now(),
    }
    provider.sessions.set(session.id, session)
    provider.transcripts.set(session.id, {
      session,
      turns: [
        {
          id: 'turn-live-1',
          status: 'inProgress',
          items: [{ kind: 'message', id: 'm1', role: 'user', text: 'working on repo' }],
        },
      ],
    })
    registry.register(provider)
    registry.bind(provider.id, session.id)

    const stateDir = path.join(tmp, 'state')
    const grantStore = new BotGrantStore(stateDir)
    const botStore = new BotStore('runner', 'runner-main', stateDir)
    const runtime = new BotPeerRuntime()
    runtime.onEvent({ kind: 'turn.started', threadId: session.id, turnId: 'turn-live-1' } satisfies AgentEvent)

    const app = Fastify()
    await app.register(websocket)
    const config = {
      host: '127.0.0.1',
      port: 0,
      stateDir,
      workspaceRoots: [repoDir],
      workspaceMountedAccess: false,
      authDisabled: true,
      trustProxy: false,
      secureCookie: false,
      sessionTtlMs: 3600_000,
      logLevel: 'silent',
    } as unknown as Config

    registerBotPeerRoutes(app, config, { runnerId: 'runner-main', grantStore, botRuntime: runtime })
    let baseUrl = ''
    const transport = new LocalBotTransport({
      selfRunnerId: 'runner-main',
      selfRunnerName: 'Main',
      localUrl: () => baseUrl,
      subscribeLocal: () => () => {},
    })
    const mirror = new BotLiveMirror(botStore, transport)
    registerBotRoutes(app, config, {
      hostMode: 'runner',
      hostRunnerId: 'runner-main',
      botStore,
      mirror,
      transport,
      issueGrantOnTarget: async (_r, req) => grantStore.issueGrant(req),
    })

    const addr = await app.listen({ host: '127.0.0.1', port: 0 })
    baseUrl = addr

    try {
      const { bot, mcpToken } = botStore.createBot({ name: 'Ops Bot', externalMcpEnabled: true })
      const issued = grantStore.issueGrant({
        botId: bot.id,
        botName: bot.name,
        botRunnerId: 'runner-main',
        targetRunnerId: 'runner-main',
        scope: { sessions: [session.id], projects: [repoDir] },
        actions: ['observe', 'read', 'send', 'create'],
      })
      botStore.upsertTarget({
        botId: bot.id,
        grantId: issued.grant.grantId,
        targetRunnerId: 'runner-main',
        targetRunnerName: 'Main',
        grantToken: issued.token,
        scope: issued.grant.scope,
        actions: issued.grant.actions,
      })

      interface RpcResponse {
        result?: {
          tools?: { name: string }[]
          resources?: { uri: string }[]
          contents?: { text: string }[]
          content?: { text: string }[]
          isError?: boolean
        }
        error?: { code: number; message: string }
      }
      const rpc = async (method: string, params?: Record<string, unknown>) => {
        const res = await fetch(`${baseUrl}/api/bot-mcp`, {
          method: 'POST',
          headers: { authorization: `Bearer ${mcpToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        })
        return res.json() as Promise<RpcResponse>
      }

      // 1. tools/list + resources/list + resources/read
      const toolsRes = await rpc('tools/list')
      const toolNames = (toolsRes.result?.tools ?? []).map((t) => t.name)
      expect(toolNames).toEqual(
        expect.arrayContaining([
          'list_sessions',
          'get_session',
          'read_session',
          'list_pending_approvals',
          'list_attention',
          'get_session_git_status',
          'get_session_git_diff',
          'send_message',
          'interrupt_session',
          'list_models',
          'create_session',
        ]),
      )

      // 1b. list_models discovers available providers, models, and reasoning efforts
      const modelsRes = await rpc('tools/call', {
        name: 'list_models',
        arguments: { runnerId: 'runner-main', provider: provider.id },
      })
      const modelsData = JSON.parse(modelsRes.result?.content?.[0]?.text ?? '{}')
      expect(modelsData.providers).toHaveLength(1)
      expect(modelsData.providers[0].id).toBe(provider.id)
      expect(modelsData.providers[0].models[0]).toMatchObject({
        id: 'fake-model-pro',
        defaultEffort: 'medium',
        efforts: ['low', 'medium', 'high'],
        contextWindow: 200000,
      })

      const resList = await rpc('resources/list')
      expect((resList.result?.resources ?? []).map((r) => r.uri)).toContain('aiveos://bot/projects')
      const projRes = await rpc('resources/read', { uri: 'aiveos://bot/projects' })
      expect(projRes.result?.contents?.[0]?.text).toContain(path.basename(repoDir))

      // 2. list_sessions exposes authorizedProjects
      const listRes = await rpc('tools/call', { name: 'list_sessions', arguments: { refresh: true } })
      const listData = JSON.parse(listRes.result?.content?.[0]?.text ?? '{}')
      expect(listData.authorizedProjects).toHaveLength(1)
      expect(listData.authorizedProjects[0].projects).toEqual([repoDir])

      // 3. get_session returns live status + lastTurn
      const detailRes = await rpc('tools/call', {
        name: 'get_session',
        arguments: { runnerId: 'runner-main', sessionId: session.id },
      })
      const detail = JSON.parse(detailRes.result?.content?.[0]?.text ?? '{}')
      expect(detail.session.status).toBe('working')
      expect(detail.lastTurn.id).toBe('turn-live-1')

      // 4. git status & diff
      const gitStatusRes = await rpc('tools/call', {
        name: 'get_session_git_status',
        arguments: { runnerId: 'runner-main', sessionId: session.id },
      })
      const gitStatus = JSON.parse(gitStatusRes.result?.content?.[0]?.text ?? '{}')
      expect(gitStatus.isRepo).toBe(true)
      expect(gitStatus.dirty).toBe(true)
      expect(gitStatus.files.some((f: { path: string }) => f.path === 'hello.txt')).toBe(true)

      const gitDiffRes = await rpc('tools/call', {
        name: 'get_session_git_diff',
        arguments: { runnerId: 'runner-main', sessionId: session.id },
      })
      const gitDiff = JSON.parse(gitDiffRes.result?.content?.[0]?.text ?? '{}')
      expect(gitDiff.diff).toContain('+line2')

      // 5. steer running turn
      const steerRes = await rpc('tools/call', {
        name: 'send_message',
        arguments: { runnerId: 'runner-main', sessionId: session.id, text: 'focus on tests', mode: 'steer' },
      })
      const steerData = JSON.parse(steerRes.result?.content?.[0]?.text ?? '{}')
      expect(steerData.ok).toBe(true)
      expect(steerData.steered).toBe(true)
      expect(provider.steers).toEqual([{ threadId: session.id, turnId: 'turn-live-1', text: 'focus on tests' }])

      // 6. interrupt running turn
      const intRes = await rpc('tools/call', {
        name: 'interrupt_session',
        arguments: { runnerId: 'runner-main', sessionId: session.id },
      })
      const intData = JSON.parse(intRes.result?.content?.[0]?.text ?? '{}')
      expect(intData.ok).toBe(true)
      expect(intData.interrupted).toBe(true)
      expect(provider.interrupts).toEqual([{ threadId: session.id, turnId: 'turn-live-1' }])

      // 7. create_session succeeds on authorized project and rejects unauthorized directory
      const createBad = await rpc('tools/call', {
        name: 'create_session',
        arguments: { runnerId: 'runner-main', cwd: tmp, provider: provider.id },
      })
      expect(createBad.result?.isError).toBe(true)

      const createOk = await rpc('tools/call', {
        name: 'create_session',
        arguments: {
          runnerId: 'runner-main',
          cwd: repoDir,
          provider: provider.id,
          model: 'fake-model-pro',
          effort: 'high',
          initialPrompt: 'run checks',
        },
      })
      expect(createOk.result?.isError).toBeUndefined()
      const created = JSON.parse(createOk.result?.content?.[0]?.text ?? '{}')
      expect(created.session.cwd).toBe(repoDir)
      expect(created.dispatched).toBe(true)
      expect(provider.startedTurns.at(-1)?.opts?.effort).toBe('high')
      expect(provider.startedTurns.at(-1)?.opts?.model).toBe('fake-model-pro')

      // 8. list_attention works
      const attnRes = await rpc('tools/call', { name: 'list_attention', arguments: {} })
      const attn = JSON.parse(attnRes.result?.content?.[0]?.text ?? '{}')
      expect(Array.isArray(attn.items)).toBe(true)
    } finally {
      mirror.close()
      botStore.close()
      grantStore.close()
      await app.close()
    }
  })

  it('creates OpenCode Bot session without read-only sandbox and writes deny permissions in opencode.json', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-bot-oc-'))
    dirs.push(tmp)
    const opencodeProvider = new ToolFakeProvider('opencode')
    registry.register(opencodeProvider)
    const grantStore = new BotGrantStore(tmp)
    try {
      await createIsolatedBotSession(
        { stateDir: tmp, port: 5901 } as Config,
        { runnerId: 'runner-oc', grantStore },
        {
          botId: 'bot_oc_test',
          botName: 'OpenCode Bot',
          provider: 'opencode',
          mcp: {
            name: 'aiveos-bot',
            url: 'http://127.0.0.1:5900/api/bot-mcp',
            headers: { Authorization: 'Bearer tok' },
          },
        },
      )
      expect(opencodeProvider.createdOpts[0]?.sandbox).toBeUndefined()
      expect(opencodeProvider.createdOpts[0]?.approvalPolicy).toBe('on-request')
      const ocJson = JSON.parse(
        fs.readFileSync(path.join(tmp, 'bot-workspaces', 'bot_oc_test', 'opencode.json'), 'utf8'),
      )
      expect(ocJson.permission).toEqual({ bash: 'deny', edit: 'deny', write: 'deny' })
    } finally {
      grantStore.close()
    }
  })

  it('relays loopback /api/bot-mcp-relay requests to configured Hub uplink', async () => {
    const hub = Fastify()
    hub.post('/api/bot-mcp', async (req, reply) => {
      return reply.header('mcp-protocol-version', '2025-03-26').send({
        echoAuth: req.headers.authorization,
        echoBody: req.body,
      })
    })
    const hubAddr = await hub.listen({ host: '127.0.0.1', port: 0 })
    const wsHubUrl = hubAddr.replace(/^http:/, 'ws:')

    const runnerApp = Fastify()
    registerBotMcpRelayRoutes(runnerApp)
    const runnerAddr = await runnerApp.listen({ host: '127.0.0.1', port: 0 })
    configureBotMcpUplink({ hubUrl: wsHubUrl })

    try {
      const noAuth = await fetch(`${runnerAddr}/api/bot-mcp-relay`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
      expect(noAuth.status).toBe(401)

      const ok = await fetch(`${runnerAddr}/api/bot-mcp-relay`, {
        method: 'POST',
        headers: { authorization: 'Bearer abs_test_token', 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
      expect(ok.status).toBe(200)
      expect(ok.headers.get('mcp-protocol-version')).toBe('2025-03-26')
      const body = (await ok.json()) as { echoAuth: string; echoBody: { method: string } }
      expect(body.echoAuth).toBe('Bearer abs_test_token')
      expect(body.echoBody.method).toBe('ping')
    } finally {
      await runnerApp.close()
      await hub.close()
    }
  })

  it('paginates Bot sessions with stable keyset cursors and rejects invalid cursors', () => {
    const mk = (sessionId: string, updatedAt: number, runnerId = 'r1') => ({
      runnerId,
      sessionId,
      title: `Session ${sessionId}`,
      provider: 'codex',
      cwd: `/repo/${sessionId}`,
      status: 'idle' as const,
      updatedAt,
      pendingApprovals: 0,
    })
    // Sorted by updatedAt DESC, runnerId ASC, sessionId ASC
    const list = [mk('s1', 300), mk('s2', 200, 'r1'), mk('s3', 200, 'r2'), mk('s4', 100)]

    const p1 = paginateBotSessions(list, { limit: 2 })
    expect(p1?.total).toBe(4)
    expect(p1?.hasMore).toBe(true)
    expect(p1?.items.map((x) => x.sessionId)).toEqual(['s1', 's2'])
    expect(p1?.nextCursor).toBeTruthy()

    // Even if a new session arrives at the top, keyset cursor does not duplicate s2.
    const withNewTop = [mk('s0', 400), ...list]
    const p2 = paginateBotSessions(withNewTop, { limit: 2, cursor: p1?.nextCursor })
    expect(p2?.total).toBe(5)
    expect(p2?.hasMore).toBe(false)
    expect(p2?.nextCursor).toBeUndefined()
    expect(p2?.items.map((x) => x.sessionId)).toEqual(['s3', 's4'])

    expect(paginateBotSessions(list, { cursor: 'bad-cursor' })).toBeNull()
  })
})
