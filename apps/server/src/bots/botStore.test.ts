import { describe, expect, it } from 'vitest'
import type { SessionSummary, Transcript } from '@aiveos/protocol'
import { allowedPath, isBotPeerPath } from '../distributed/wire.js'
import { BotGrantStore } from './grantStore.js'
import { compactTranscriptForBot } from './peerRoutes.js'
import { BotStore } from './botStore.js'
import { BotLiveMirror } from './mirror.js'
import type { BotPeerTransport } from './transport.js'

describe('wire bot peer path security', () => {
  it('restricts botPeerOnly paths strictly to /api/bot-peer/* and /ws/bot-peer', () => {
    expect(isBotPeerPath('/api/bot-peer/sessions', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/approvals', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/transcript', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/send', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/create-session', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/interrupt', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/session-detail', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/git-status', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/git-diff', false)).toBe(true)
    expect(isBotPeerPath('/api/bot-peer/models', false)).toBe(true)
    expect(isBotPeerPath('/ws/bot-peer', true)).toBe(true)

    expect(isBotPeerPath('/api/sessions', false)).toBe(false)
    expect(isBotPeerPath('/api/files/content', false)).toBe(false)
    expect(isBotPeerPath('/api/bot-grants', false)).toBe(false)
    expect(isBotPeerPath('/ws/terminal', true)).toBe(false)
    expect(isBotPeerPath('/ws', true)).toBe(false)

    expect(allowedPath('/api/bot-grants', false)).toBe(true)
    expect(allowedPath('/api/bots/bot_123/rotate-token', false)).toBe(true)
    expect(allowedPath('/api/bots/bot_123/revoke-token', false)).toBe(true)
    expect(allowedPath('/api/bots/bot_123/targets/grant_1', false)).toBe(true)
    expect(allowedPath('/api/bot-peer/send', false)).toBe(true)
    expect(allowedPath('/api/bot-peer/models', false)).toBe(true)
    expect(allowedPath('/api/git/log', false)).toBe(true)
    expect(allowedPath('/api/git/commit-diff', false)).toBe(true)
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

describe('BotLiveMirror', () => {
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
