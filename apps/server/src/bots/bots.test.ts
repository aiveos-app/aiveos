import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import websocket from '@fastify/websocket'
import type {
  AgentEvent,
  AgentInput,
  BotPeerSendResponse,
  BotPeerTranscriptSummary,
  BotSessionRecord,
  CreateBotChatResponse,
  CreateBotResponse,
  IssueBotGrantResponse,
  SessionStatus,
  SessionSummary,
  Transcript,
} from '@aiveos/protocol'
import type { Config } from '../config.js'
import { registry } from '../providers/registry.js'
import type { AgentProvider, CreateSessionOptions } from '../providers/types.js'
import { registerSessionRoutes } from '../routes/sessions.js'
import { allowedPath, isBotPeerPath } from '../distributed/wire.js'
import { BotGrantStore } from './grantStore.js'
import { BotPeerRuntime } from './peerRuntime.js'
import {
  compactTranscriptForBot,
  createIsolatedBotSession,
  deleteIsolatedBotSession,
  registerBotPeerRoutes,
} from './peerRoutes.js'
import { BotStore } from './botStore.js'
import { BotLiveMirror } from './mirror.js'
import { registerBotRoutes } from './routes.js'
import type { BotPeerTransport } from './transport.js'
import { isBotWorkspacePath } from './workspace.js'

function makeConfig(stateDir = ''): Config {
  return {
    port: 0,
    host: '127.0.0.1',
    pin: '',
    authDisabled: true,
    trustProxy: false,
    logLevel: 'silent',
    stateDir,
    webDist: '',
    workspaceRoots: [process.cwd()],
    workspaceDefaultCwd: process.cwd(),
    workspaceMountedAccess: true,
    agentsDir: '',
    codex: { port: 0 },
    opencode: { port: 0 },
    terminal: { enabled: false, idleTimeoutMs: 60_000 },
  } as unknown as Config
}

function createFakeProvider(id: string, sessions: SessionSummary[], transcripts: Map<string, Transcript>) {
  const listeners = new Set<(event: AgentEvent) => void>()
  const sent: { sessionId: string; input: AgentInput[]; opts: unknown }[] = []
  const createdOpts: CreateSessionOptions[] = []
  const provider: AgentProvider & { _sent: typeof sent; _createdOpts: typeof createdOpts } = {
    id,
    displayName: id,
    probe: async () => ({ id, displayName: id, available: true, authenticated: true }),
    start: async () => {},
    stop: async () => {},
    subscribe: (listener: (event: AgentEvent) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    listProjects: async () => [],
    listSessions: async () => sessions,
    getSession: async (sessionId: string) => sessions.find((s) => s.id === sessionId) ?? null,
    getTranscript: async (sessionId: string) => transcripts.get(sessionId) ?? null,
    createSession: async (opts: CreateSessionOptions) => {
      createdOpts.push(opts)
      const created: SessionSummary = {
        id: `created-${sessions.length + 1}`,
        provider: id,
        title: '新建 Bot 会话',
        preview: '',
        cwd: opts.cwd,
        status: 'idle',
        needsAttention: false,
        updatedAt: Date.now(),
        createdAt: Date.now(),
      }
      sessions.push(created)
      transcripts.set(created.id, { session: created, turns: [] })
      return created
    },
    resumeSession: async () => null,
    startTurn: async (sessionId: string, input: AgentInput[], opts?: unknown) => {
      sent.push({ sessionId, input, opts })
      return { turnId: `turn-${sent.length}` }
    },
    steer: async () => {},
    interrupt: async () => {},
    answerApproval: async () => {},
    listModels: async () => [],
    deleteSession: async () => {},
    renameSession: async () => {},
    archiveSession: async () => {},
    pinSession: async () => {},
    _sent: sent,
    _createdOpts: createdOpts,
  }
  return provider
}

describe('wire bot peer path security', () => {
  it('restricts botPeerOnly paths strictly to /api/bot-peer/* and /ws/bot-peer', () => {
    expect(isBotPeerPath('/api/bot-peer/sessions', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/approvals', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/transcript', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/send', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/create-session', false)).toBe(true)
    expect(isBotPeerPath('/ws/bot-peer', true)).toBe(true)

    expect(isBotPeerPath('/api/sessions', false)).toBe(false)
    expect(isBotPeerPath('/api/files/content', false)).toBe(false)
    expect(isBotPeerPath('/api/bot-grants', false)).toBe(false)
    expect(isBotPeerPath('/ws/terminal', true)).toBe(false)
    expect(isBotPeerPath('/ws', true)).toBe(false)

    expect(allowedPath('/api/bot-grants', false)).toBe(true)
    expect(allowedPath('/api/bots/bot_123/targets/grant_1', false)).toBe(true)
    expect(allowedPath('/api/bot-peer/send', false)).toBe(true)
    expect(allowedPath('/ws/bot-peer', true)).toBe(true)
  })
})

describe('BotGrantStore', () => {
  it('issues, verifies, scopes, revokes, and audits grants', () => {
    const store = new BotGrantStore()
    const issued = store.issueGrant({
      botId: 'bot_alpha',
      botName: '全局监督',
      botRunnerId: 'runner-a',
      targetRunnerId: 'runner-b',
      scope: { sessions: ['s1', 's2'], projects: [process.cwd()] },
      actions: ['observe', 'read', 'send'],
    })

    expect(issued.token.startsWith('abg_')).toBe(true)
    const verified = store.verifyToken(issued.token)
    expect(verified?.grantId).toBe(issued.grant.grantId)
    if (!verified) throw new Error('expected verified grant')
    expect(store.verifyToken(`${issued.token}x`)).toBeUndefined()

    expect(store.allowsSession(verified, 's1', 'read')).toBe(true)
    expect(store.allowsSession(verified, 's3', 'read')).toBe(false)
    expect(store.allowsSession(verified, 's1', 'create')).toBe(false)
    expect(store.allowsProject(verified, process.cwd(), 'observe')).toBe(true)

    store.addSessionToGrant(issued.grant.grantId, 's3')
    const refreshed = store.getGrant(issued.grant.grantId)
    if (!refreshed) throw new Error('expected refreshed grant')
    expect(store.allowsSession(refreshed, 's3', 'read')).toBe(true)

    expect(store.listAudit().length).toBeGreaterThan(0)
    expect(store.revokeGrant(issued.grant.grantId)).toBe(true)
    expect(store.verifyToken(issued.token)).toBeUndefined()
    store.close()
  })

  it('rejects expired grants', () => {
    const store = new BotGrantStore()
    const issued = store.issueGrant({
      botId: 'bot_exp',
      botName: '临时 Bot',
      botRunnerId: 'runner-a',
      targetRunnerId: 'runner-b',
      scope: { sessions: ['s1'] },
      actions: ['observe'],
      expiresAt: Date.now() - 1000,
    })
    expect(store.verifyToken(issued.token)).toBeUndefined()
    store.close()
  })

  it('tracks registered bot sessions in O(1) and invalidates cached grants on update and revoke', () => {
    const store = new BotGrantStore()
    try {
      expect(store.isBotSession('bot-sess-1')).toBe(false)
      store.registerBotSession({
        sessionId: 'bot-sess-1',
        botId: 'bot_alpha',
        botName: 'Alpha',
        runnerId: 'runner-a',
        provider: 'codex',
        title: 'Alpha',
        cwd: '/tmp/bot',
        mcp: { name: 'aiveos-bot', url: 'http://127.0.0.1:5900/api/bot-mcp' },
      })
      store.registerBotSession({
        sessionId: 'bot-sess-2',
        botId: 'bot_alpha',
        botName: 'Alpha',
        runnerId: 'runner-a',
        provider: 'codex',
        title: 'Alpha 2',
        cwd: '/tmp/bot',
        mcp: { name: 'aiveos-bot', url: 'http://127.0.0.1:5900/api/bot-mcp' },
      })
      expect(store.isBotSession('bot-sess-1')).toBe(true)
      expect(store.isBotSession('bot-sess-2')).toBe(true)
      expect(store.removeBotSession('bot-sess-1')).toBe(true)
      expect(store.isBotSession('bot-sess-1')).toBe(false)
      expect(store.removeBotSessionsByBot('bot_alpha')).toBe(1)
      expect(store.isBotSession('bot-sess-2')).toBe(false)

      const issued = store.issueGrant({
        botId: 'bot_alpha',
        botName: 'Alpha',
        botRunnerId: 'runner-a',
        targetRunnerId: 'runner-b',
        scope: { sessions: ['s1'] },
        actions: ['observe'],
      })
      // Populate cache and verify caller mutation does not poison cache.
      const first = store.getGrant(issued.grant.grantId)
      expect(first?.scope.sessions).toEqual(['s1'])
      first?.scope.sessions.push('mutated')
      expect(store.getGrant(issued.grant.grantId)?.scope.sessions).toEqual(['s1'])

      // addSessionToGrant invalidates cached grant.
      store.addSessionToGrant(issued.grant.grantId, 's2')
      expect(store.getGrant(issued.grant.grantId)?.scope.sessions).toEqual(['s1', 's2'])

      // issueGrant (update) invalidates cached grant.
      store.issueGrant({
        grantId: issued.grant.grantId,
        botId: 'bot_alpha',
        botName: 'Alpha Updated',
        botRunnerId: 'runner-a',
        targetRunnerId: 'runner-b',
        scope: { sessions: ['s3'] },
        actions: ['observe', 'read'],
      })
      const updated = store.getGrant(issued.grant.grantId)
      expect(updated?.botName).toBe('Alpha Updated')
      expect(updated?.scope.sessions).toEqual(['s3'])
      expect(updated?.actions).toEqual(['observe', 'read'])

      // revokeGrant invalidates cached grant.
      expect(store.revokeGrant(issued.grant.grantId)).toBe(true)
      expect(store.getGrant(issued.grant.grantId)).toBeUndefined()
    } finally {
      store.close()
    }
  })
})

describe('compactTranscriptForBot', () => {
  it('keeps tail turns and enforces maxChars truncation', () => {
    const session: SessionSummary = {
      id: 's1',
      provider: 'fake',
      title: '测试会话',
      preview: '',
      cwd: process.cwd(),
      status: 'idle',
      needsAttention: false,
      updatedAt: 100,
      createdAt: 100,
    }
    const transcript: Transcript = {
      session,
      turns: [
        { id: 't1', status: 'completed', items: [{ kind: 'message', id: 'm1', role: 'user', text: 'turn 1' }] },
        { id: 't2', status: 'completed', items: [{ kind: 'message', id: 'm2', role: 'user', text: 'turn 2' }] },
        {
          id: 't3',
          status: 'completed',
          items: [{ kind: 'message', id: 'm3', role: 'assistant', text: 'A'.repeat(2000) }],
        },
      ],
    }
    const summary = compactTranscriptForBot('runner-b', transcript, 2, 600)
    expect(summary.turns.map((t) => t.id)).toEqual(['t2', 't3'])
    expect(summary.truncated).toBe(true)
    expect((summary.turns[1].items[0].text ?? '').length).toBeLessThanOrEqual(600)
  })
})

describe('End-to-end Bot Peer Routes + LiveMirror + MCP Server', () => {
  let app: FastifyInstance
  let tempStateDir: string
  let grantStore: BotGrantStore
  let botStore: BotStore
  let mirror: BotLiveMirror
  let botRuntime: BotPeerRuntime
  let provider: AgentProvider & {
    _sent: { sessionId: string; input: AgentInput[]; opts: unknown }[]
    _createdOpts: CreateSessionOptions[]
  }
  let originalProviders: AgentProvider[]

  beforeEach(async () => {
    originalProviders = registry.list()
    tempStateDir = mkdtempSync(join(tmpdir(), 'aiveos-bots-test-'))
    const sessions: SessionSummary[] = [
      {
        id: 'sess-allowed',
        provider: 'bot-test-provider',
        title: '构建修复会话',
        preview: '',
        cwd: process.cwd(),
        status: 'idle',
        needsAttention: false,
        updatedAt: Date.now(),
        createdAt: Date.now(),
      },
      {
        id: 'sess-secret',
        provider: 'bot-test-provider',
        title: '未授权私密会话',
        preview: '',
        cwd: process.cwd(),
        status: 'working',
        needsAttention: false,
        updatedAt: Date.now(),
        createdAt: Date.now(),
      },
    ]
    const transcripts = new Map<string, Transcript>([
      [
        'sess-allowed',
        {
          session: sessions[0],
          turns: [
            {
              id: 't1',
              status: 'completed',
              items: [
                { kind: 'message', id: 'i1', role: 'user', text: '请跑一下单测' },
                {
                  kind: 'command',
                  id: 'i2',
                  command: 'npm test',
                  status: 'failed',
                  output: 'AssertionError',
                  exitCode: 1,
                },
                { kind: 'message', id: 'i3', role: 'assistant', text: '单测有 1 个失败用例。' },
              ],
            },
          ],
        },
      ],
      ['sess-secret', { session: sessions[1], turns: [] }],
    ])

    provider = createFakeProvider('bot-test-provider', sessions, transcripts) as typeof provider
    registry.register(provider)
    registry.bind('bot-test-provider', 'sess-allowed')
    registry.bind('bot-test-provider', 'sess-secret')

    app = Fastify({ logger: false })
    await app.register(websocket)

    const config = makeConfig(tempStateDir)
    grantStore = new BotGrantStore()
    botRuntime = new BotPeerRuntime()
    registerBotPeerRoutes(app, config, {
      runnerId: 'runner-b',
      grantStore,
      botRuntime,
      humanActiveGuardMs: 60_000,
    })
    registerSessionRoutes(app, config, undefined, undefined, undefined, undefined, undefined, (id) =>
      grantStore.isBotSession(id),
    )

    botStore = new BotStore('hub', 'hub-main')
    const transport: BotPeerTransport = {
      runnerName: (id) => (id === 'runner-b' ? '构建机 B' : id),
      isOnline: (id) => id === 'runner-b',
      request: async (targetRunnerId, path, body) => {
        if (targetRunnerId !== 'runner-b') return { status: 404, body: { error: 'unknown_runner' } as never }
        const res = await app.inject({ method: 'POST', url: path, payload: body })
        return { status: res.statusCode, body: res.json() }
      },
      subscribe: (targetRunnerId, grantToken, callbacks) => {
        if (targetRunnerId !== 'runner-b') {
          callbacks.onState(false)
          return () => {}
        }
        const grant = grantStore.verifyToken(grantToken)
        if (!grant) {
          callbacks.onState(false)
          return () => {}
        }
        callbacks.onState(true)
        callbacks.onReady?.()
        return botRuntime.subscribe((event) => {
          const current = grantStore.getGrant(grant.grantId)
          if (!current) return
          const threadId =
            event.kind === 'approval.requested'
              ? event.approval.threadId
              : 'threadId' in event
                ? event.threadId
                : undefined
          if (threadId && current.scope.sessions.includes(threadId)) callbacks.onEvent(event)
        })
      },
    }
    mirror = new BotLiveMirror(botStore, transport)
    mirror.start()

    registerBotRoutes(app, config, {
      hostMode: 'hub',
      hostRunnerId: 'hub-main',
      botStore,
      mirror,
      transport,
      issueGrantOnTarget: async (_runnerId, request) => {
        const res = await app.inject({ method: 'POST', url: '/api/bot-grants', payload: request })
        return res.json<IssueBotGrantResponse>()
      },
      revokeGrantOnTarget: async (_runnerId, grantId) => {
        await app.inject({ method: 'DELETE', url: `/api/bot-grants/${grantId}` })
      },
      mcpUrlForRunner: (_runnerId, mcpPath) => `http://127.0.0.1:5900${mcpPath}`,
      createBotSessionOnRunner: async (_runnerId, payload) =>
        createIsolatedBotSession(config, { runnerId: 'runner-b', grantStore }, payload),
      deleteBotSessionOnRunner: async (_runnerId, sessionId) => {
        await deleteIsolatedBotSession(grantStore, sessionId)
      },
      getBotSessionStatusesOnRunner: async (_runnerId, sessionIds) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/bot-sessions/statuses',
          payload: { sessionIds },
        })
        return res.json<{ statuses: Record<string, SessionStatus> }>().statuses
      },
    })
    await app.ready()
  })

  afterEach(async () => {
    mirror.close()
    botStore.close()
    grantStore.close()
    await app.close()
    rmSync(tempStateDir, { recursive: true, force: true })
    // Keep fake test provider isolated from other tests.
    const listMap = (registry as unknown as { providers?: Map<string, AgentProvider> }).providers
    if (listMap) {
      for (const key of [...listMap.keys()]) {
        if (!originalProviders.some((p) => p.id === key)) listMap.delete(key)
      }
    }
    vi.restoreAllMocks()
  })

  async function mcpCall(token: string, method: string, params?: Record<string, unknown>) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/bot-mcp',
      headers: { authorization: `Bearer ${token}` },
      payload: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) },
    })
    return { status: res.statusCode, body: res.body ? res.json() : undefined }
  }

  it('enforces scope, live 0-token mirror, anti-collision guards, and revocation over MCP', async () => {
    // 1. Create bot
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/bots',
      payload: { name: '全局监督助手', description: '管理多机 12 个会话' },
    })
    expect(createdRes.statusCode).toBe(201)
    const { bot, mcpToken } = createdRes.json<CreateBotResponse>()

    // 2. Bind runner-b with ONLY sess-allowed (NOT sess-secret)
    const bindRes = await app.inject({
      method: 'POST',
      url: `/api/bots/${bot.id}/targets`,
      payload: {
        targetRunnerId: 'runner-b',
        scope: { sessions: ['sess-allowed'], projects: [process.cwd()] },
        actions: ['observe', 'read', 'send', 'create'],
      },
    })
    expect(bindRes.statusCode).toBe(201)
    const grantId = bindRes.json<{ target: { grantId: string } }>().target.grantId

    // 3. MCP initialize & tools/list
    const init = await mcpCall(mcpToken, 'initialize', { protocolVersion: '2025-03-26' })
    expect(init.status).toBe(200)
    expect(init.body.result.serverInfo.name).toBe('aiveos-bot-mcp')

    const tools = await mcpCall(mcpToken, 'tools/list')
    const names = tools.body.result.tools.map((t: { name: string }) => t.name)
    expect(names).toEqual(['list_sessions', 'read_session', 'list_pending_approvals', 'send_message', 'create_session'])

    // 4. list_sessions returns ONLY sess-allowed, never sess-secret
    const listed = await mcpCall(mcpToken, 'tools/call', { name: 'list_sessions', arguments: { refresh: true } })
    const listedData = JSON.parse(listed.body.result.content[0].text)
    expect(listedData.count).toBe(1)
    expect(listedData.sessions[0].sessionId).toBe('sess-allowed')
    expect(listedData.sessions[0].runnerName).toBe('构建机 B')

    // 5. read_session works on sess-allowed and blocks sess-secret
    const readOk = await mcpCall(mcpToken, 'tools/call', {
      name: 'read_session',
      arguments: { runnerId: 'runner-b', sessionId: 'sess-allowed', tailTurns: 2 },
    })
    expect(readOk.body.result.isError).toBeUndefined()
    const transcript = JSON.parse(readOk.body.result.content[0].text) as BotPeerTranscriptSummary
    expect(transcript.turns).toHaveLength(1)

    const readDenied = await mcpCall(mcpToken, 'tools/call', {
      name: 'read_session',
      arguments: { runnerId: 'runner-b', sessionId: 'sess-secret' },
    })
    expect(readDenied.body.result.isError).toBe(true)

    // 6. Real-time approval event updates mirror + attention + blocks send_message (waiting_human)
    botRuntime.onEvent({
      kind: 'approval.requested',
      approval: {
        requestId: 'req-1',
        threadId: 'sess-allowed',
        turnId: 't2',
        itemId: 'item-1',
        type: 'command',
        title: '运行 rm -rf dist',
        reason: '需要确认删除操作',
        availableDecisions: ['accept', 'decline'],
      },
    })

    const attentionRes = await app.inject({ method: 'GET', url: '/api/bots/attention' })
    expect(attentionRes.statusCode).toBe(200)
    expect(attentionRes.json().data[0].kind).toBe('approval')
    expect(attentionRes.json().data[0].sessionId).toBe('sess-allowed')

    const blockedByApproval = await mcpCall(mcpToken, 'tools/call', {
      name: 'send_message',
      arguments: { runnerId: 'runner-b', sessionId: 'sess-allowed', text: '继续修', idempotencyKey: 'k1' },
    })
    const blockedPayload = JSON.parse(blockedByApproval.body.result.content[0].text) as BotPeerSendResponse
    expect(blockedPayload.ok).toBe(false)
    if (!blockedPayload.ok) expect(blockedPayload.blocked).toBe('waiting_human')

    // 7. Resolve approval -> human active blocks `if_idle`, allows `queue`
    botRuntime.onEvent({ kind: 'approval.resolved', threadId: 'sess-allowed', requestId: 'req-1' })
    botRuntime.onEvent({ kind: 'session.status', threadId: 'sess-allowed', status: 'idle' })
    botRuntime.recordHumanActivity('sess-allowed', Date.now())

    const blockedByHuman = await mcpCall(mcpToken, 'tools/call', {
      name: 'send_message',
      arguments: {
        runnerId: 'runner-b',
        sessionId: 'sess-allowed',
        text: '顺便重跑测试',
        mode: 'if_idle',
        idempotencyKey: 'k2',
      },
    })
    const humanPayload = JSON.parse(blockedByHuman.body.result.content[0].text) as BotPeerSendResponse
    expect(humanPayload.ok).toBe(false)
    if (!humanPayload.ok) expect(humanPayload.blocked).toBe('human_active')

    const queuedOk = await mcpCall(mcpToken, 'tools/call', {
      name: 'send_message',
      arguments: {
        runnerId: 'runner-b',
        sessionId: 'sess-allowed',
        text: '排在后面重跑单测',
        mode: 'queue',
        idempotencyKey: 'k3',
      },
    })
    const queuedPayload = JSON.parse(queuedOk.body.result.content[0].text) as BotPeerSendResponse
    expect(queuedPayload.ok).toBe(true)
    expect(provider._sent).toHaveLength(1)

    // 8. create_session inside authorized cwd succeeds and auto-grants newly created session
    const createdSess = await mcpCall(mcpToken, 'tools/call', {
      name: 'create_session',
      arguments: {
        runnerId: 'runner-b',
        cwd: process.cwd(),
        provider: 'bot-test-provider',
        initialPrompt: '检查构建状态',
      },
    })
    expect(createdSess.body.result.isError).toBeUndefined()
    const createdBody = JSON.parse(createdSess.body.result.content[0].text)
    expect(createdBody.dispatched).toBe(true)
    expect(grantStore.getGrant(grantId)?.scope.sessions).toContain(createdBody.session.sessionId)

    // 9. Revoking target grant immediately blocks subsequent access
    const revokeRes = await app.inject({ method: 'DELETE', url: `/api/bots/${bot.id}/targets/${grantId}` })
    expect(revokeRes.statusCode).toBe(200)
    expect(grantStore.getGrant(grantId)).toBeUndefined()

    const afterRevoke = await mcpCall(mcpToken, 'tools/call', {
      name: 'read_session',
      arguments: { runnerId: 'runner-b', sessionId: 'sess-allowed' },
    })
    expect(afterRevoke.body.result.isError).toBe(true)

    // 10. Rotating MCP token invalidates old token
    const rotateRes = await app.inject({ method: 'POST', url: `/api/bots/${bot.id}/rotate-token` })
    expect(rotateRes.statusCode).toBe(200)
    const oldTokenCheck = await mcpCall(mcpToken, 'tools/list')
    expect(oldTokenCheck.status).toBe(401)
    const newTokenCheck = await mcpCall(rotateRes.json().mcpToken, 'tools/list')
    expect(newTokenCheck.status).toBe(200)
  })

  it('isolates Bot workspace, per-session MCP credentials, and hides Bot chats from ordinary session list', async () => {
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/bots',
      payload: { name: '隔离总助理', description: '只看授权会话', icon: 'rocket' },
    })
    expect(createdRes.statusCode).toBe(201)
    const { bot } = createdRes.json<CreateBotResponse>()
    expect(bot.icon).toBe('rocket')

    const emojiRes = await app.inject({
      method: 'PATCH',
      url: `/api/bots/${bot.id}`,
      payload: { icon: '🦊' },
    })
    expect(emojiRes.statusCode).toBe(200)
    expect(emojiRes.json<{ bot: { icon?: string } }>().bot.icon).toBe('🦊')

    // Launch a dedicated isolated Bot chat
    const chatRes = await app.inject({
      method: 'POST',
      url: `/api/bots/${bot.id}/chat`,
      payload: { runnerId: 'runner-b', provider: 'bot-test-provider' },
    })
    expect(chatRes.statusCode).toBe(201)
    const chat = chatRes.json<CreateBotChatResponse>()

    // 1. Workspace is isolated under <stateDir>/bot-workspaces/<botId> with its own git boundary
    //    and references BOT_INSTRUCTIONS.md in the same directory instead of duplicating rules.
    expect(isBotWorkspacePath(tempStateDir, chat.session.cwd)).toBe(true)
    expect(existsSync(join(chat.session.cwd, '.git', 'HEAD'))).toBe(true)
    expect(existsSync(join(chat.session.cwd, '.git', 'objects'))).toBe(true)
    expect(existsSync(join(chat.session.cwd, '.git', 'refs', 'heads'))).toBe(true)
    expect(existsSync(join(chat.session.cwd, 'BOT_INSTRUCTIONS.md'))).toBe(true)
    expect(existsSync(join(chat.session.cwd, 'AGENTS.md'))).toBe(true)
    expect(existsSync(join(chat.session.cwd, 'CLAUDE.md'))).toBe(true)
    expect(existsSync(join(chat.session.cwd, 'opencode.json'))).toBe(true)
    expect(readFileSync(join(chat.session.cwd, 'AGENTS.md'), 'utf8')).toContain('BOT_INSTRUCTIONS.md')
    expect(readFileSync(join(chat.session.cwd, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n@BOT_INSTRUCTIONS.md\n')

    // 2. Per-session MCP & read-only sandbox injected into provider.createSession; ordinary sessions have NO MCP
    const lastCreate = provider._createdOpts.at(-1)
    expect(lastCreate?.sandbox).toBe('read-only')
    expect(lastCreate?.mcpServer?.name).toBe('aiveos-bot')
    expect(lastCreate?.mcpServer?.url).toBe('http://127.0.0.1:5900/api/bot-mcp')
    const sessionBearer = lastCreate?.mcpServer?.headers?.Authorization?.replace(/^Bearer /, '') ?? ''
    expect(sessionBearer.startsWith('abs_')).toBe(true)
    expect(grantStore.getBotSession('sess-allowed')).toBeUndefined()
    expect(grantStore.getBotSession(chat.session.id)?.mcp.name).toBe('aiveos-bot')

    // 3. Dedicated session token authenticates /api/bot-mcp
    const mcpWithSessionToken = await mcpCall(sessionBearer, 'tools/list')
    expect(mcpWithSessionToken.status).toBe(200)

    // 4. Ordinary GET /api/sessions hides the Bot session; GET /api/bots/:id/chats lists it
    const ordinaryList = await app.inject({ method: 'GET', url: '/api/sessions?provider=all' })
    const ordinaryIds = ordinaryList.json<{ data: SessionSummary[] }>().data.map((s) => s.id)
    expect(ordinaryIds).toContain('sess-allowed')
    expect(ordinaryIds).not.toContain(chat.session.id)

    const botChatsRes = await app.inject({ method: 'GET', url: `/api/bots/${bot.id}/chats` })
    expect(botChatsRes.json().data.map((c: { sessionId: string }) => c.sessionId)).toEqual([chat.session.id])

    // 5. Disabling the Bot immediately invalidates its per-session MCP token
    await app.inject({ method: 'PATCH', url: `/api/bots/${bot.id}`, payload: { enabled: false } })
    const mcpWhileDisabled = await mcpCall(sessionBearer, 'tools/list')
    expect(mcpWhileDisabled.status).toBe(401)

    // 6. Re-enabling works, deleting Bot chat revokes its session MCP token permanently
    await app.inject({ method: 'PATCH', url: `/api/bots/${bot.id}`, payload: { enabled: true } })
    expect((await mcpCall(sessionBearer, 'tools/list')).status).toBe(200)

    const delRes = await app.inject({ method: 'DELETE', url: `/api/bots/${bot.id}/chats/${chat.session.id}` })
    expect(delRes.statusCode).toBe(200)
    expect((await mcpCall(sessionBearer, 'tools/list')).status).toBe(401)
  })

  it('inherits existing full-access permissions on send, but blocks privilege elevation without user confirmation', async () => {
    const grant = grantStore.issueGrant({
      botId: 'bot_perm',
      botName: '权限测试 Bot',
      botRunnerId: 'hub-main',
      targetRunnerId: 'runner-b',
      scope: { sessions: ['sess-allowed'] },
      actions: ['observe', 'read', 'send'],
    })

    // 1. Target session has default (workspace-write / on-request) -> attempting to elevate is blocked
    const elevateRes = await app.inject({
      method: 'POST',
      url: '/api/bot-peer/send',
      payload: {
        grantToken: grant.token,
        sessionId: 'sess-allowed',
        text: '请用完全访问运行',
        idempotencyKey: 'elevate-1',
        sandbox: 'danger-full-access',
        approvalPolicy: 'never',
      },
    })
    expect(elevateRes.statusCode).toBe(200)
    const elevateBody = elevateRes.json<BotPeerSendResponse>()
    expect(elevateBody.ok).toBe(false)
    if (!elevateBody.ok) expect(elevateBody.blocked).toBe('elevation_requires_human')

    // 2. When target session ALREADY has full-access (danger-full-access / never), Bot inherits it faithfully
    const origGetSession = provider.getSession.bind(provider)
    provider.getSession = async (id: string) => {
      const s = await origGetSession(id)
      return s && id === 'sess-allowed' ? { ...s, sandbox: 'danger-full-access', approvalPolicy: 'never' } : s
    }

    const inheritRes = await app.inject({
      method: 'POST',
      url: '/api/bot-peer/send',
      payload: {
        grantToken: grant.token,
        sessionId: 'sess-allowed',
        text: '继续跑完构建',
        idempotencyKey: 'inherit-1',
      },
    })
    expect(inheritRes.statusCode).toBe(200)
    expect(inheritRes.json<BotPeerSendResponse>().ok).toBe(true)
    expect(provider._sent.at(-1)?.opts).toMatchObject({
      sandbox: 'danger-full-access',
      approvalPolicy: 'never',
    })
  })

  it('reports live Bot chat statuses through /api/bot-sessions/statuses and /api/bots/:id/chats', async () => {
    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/bots',
      payload: { name: '状态监测 Bot' },
    })
    const { bot } = createdRes.json<CreateBotResponse>()
    const chatRes = await app.inject({
      method: 'POST',
      url: `/api/bots/${bot.id}/chat`,
      payload: { runnerId: 'runner-b', provider: 'bot-test-provider' },
    })
    expect(chatRes.statusCode).toBe(201)
    const chat = chatRes.json<CreateBotChatResponse>()
    expect(chat.botSession.status).toBe('idle')

    const readStatus = async () => {
      const res = await app.inject({ method: 'GET', url: `/api/bots/${bot.id}/chats` })
      expect(res.statusCode).toBe(200)
      return res.json<{ data: BotSessionRecord[] }>().data[0]?.status
    }

    expect(await readStatus()).toBe('idle')

    botRuntime.onEvent({ kind: 'session.status', threadId: chat.session.id, status: 'working' })
    expect(await readStatus()).toBe('working')

    botRuntime.onEvent({
      kind: 'approval.requested',
      approval: {
        requestId: 'req-bot-1',
        threadId: chat.session.id,
        turnId: 'turn-1',
        itemId: 'item-1',
        type: 'command',
        title: 'npm test',
        availableDecisions: ['accept', 'decline'],
      },
    })
    expect(await readStatus()).toBe('waitingApproval')

    botRuntime.onEvent({ kind: 'approval.resolved', threadId: chat.session.id, requestId: 'req-bot-1' })
    expect(await readStatus()).toBe('working')

    botRuntime.onEvent({ kind: 'turn.completed', threadId: chat.session.id, turnId: 'turn-1', status: 'failed' })
    expect(await readStatus()).toBe('error')

    botRuntime.onEvent({ kind: 'session.status', threadId: chat.session.id, status: 'idle' })
    expect(await readStatus()).toBe('idle')
  })

  it('deduplicates concurrent BotLiveMirror.refreshTarget calls into a single in-flight request', async () => {
    const localBotStore = new BotStore('hub', 'hub-main')
    let resolveSessions!: () => void
    let requestCount = 0
    const fakeTransport: BotPeerTransport = {
      isOnline: () => true,
      request: async (_runnerId, path) => {
        if (path === '/api/bot-peer/sessions') {
          requestCount++
          await new Promise<void>((resolve) => {
            resolveSessions = resolve
          })
          return { status: 200, body: { data: [] } as never }
        }
        return { status: 200, body: { data: [] } as never }
      },
      subscribe: (_runnerId, _token, callbacks) => {
        callbacks.onState(true)
        callbacks.onReady?.()
        return () => {}
      },
    }
    const localMirror = new BotLiveMirror(localBotStore, fakeTransport)
    try {
      const { bot } = localBotStore.createBot({ name: 'Single-flight Bot' })
      localBotStore.upsertTarget({
        botId: bot.id,
        grantId: 'grant_single_flight',
        targetRunnerId: 'runner-b',
        grantToken: 'abg_' + 'a'.repeat(64),
        scope: { sessions: ['s1'] },
        actions: ['observe'],
      })
      localMirror.syncSubscriptions()
      const p1 = localMirror.refreshTarget('grant_single_flight')
      const p2 = localMirror.refreshTarget('grant_single_flight')
      const p3 = localMirror.refreshTarget('grant_single_flight')
      expect(requestCount).toBe(1)
      resolveSessions()
      await Promise.all([p1, p2, p3])
      expect(requestCount).toBe(1)
    } finally {
      localMirror.close()
      localBotStore.close()
    }
  })
})
