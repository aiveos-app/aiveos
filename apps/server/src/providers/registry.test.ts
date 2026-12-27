import { describe, expect, it, vi } from 'vitest'
import type { AgentProvider } from './types.js'
import { registry } from './registry.js'

function stubProvider(id: string, getSession: AgentProvider['getSession']): AgentProvider {
  return {
    id,
    displayName: id,
    probe: async () => ({ id, displayName: id, available: true }),
    start: async () => {},
    stop: async () => {},
    subscribe: () => () => {},
    listModels: async () => [],
    listProjects: async () => [],
    listSessions: async () => [],
    getSession,
    getTranscript: async () => null,
    createSession: async () => {
      throw new Error('not implemented')
    },
    resumeSession: async () => null,
    renameSession: async () => {},
    deleteSession: async () => {},
    startTurn: async () => ({ turnId: 't1' }),
    steer: async () => {},
    interrupt: async () => {},
    answerApproval: async () => {},
  }
}

describe('registry.forSession', () => {
  it('queries providers concurrently, preserves registration priority, and falls back to default', async () => {
    const started: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })

    const p1 = stubProvider('test-p1', async (id) => {
      started.push('p1')
      await firstGate
      return id === 'both' ? ({ id } as never) : null
    })
    const p2 = stubProvider('test-p2', async (id) => {
      started.push('p2')
      if (id === 'only-p2' || id === 'both') return { id } as never
      if (id === 'err-p2') throw new Error('backend offline')
      return null
    })

    // Fresh registry instances aren't exported; register unique test providers
    // and ensure they do not disturb other tests by using unique ids.
    registry.register(p1)
    registry.register(p2)
    const log = vi.fn()
    const prevLog = registry.log
    registry.log = log

    try {
      // Both providers start concurrently before p1 resolves.
      const lookup = registry.forSession('only-p2')
      expect(started).toEqual(['p1', 'p2'])
      releaseFirst()
      expect((await lookup)?.id).toBe('test-p2')
      // Subsequent call hits the binding cache without querying providers again.
      started.length = 0
      expect((await registry.forSession('only-p2'))?.id).toBe('test-p2')
      expect(started).toEqual([])

      // Registration order wins when multiple providers match.
      expect((await registry.forSession('both'))?.id).toBe('test-p1')

      // Errors are logged and fallback returns default provider.
      expect(await registry.forSession('err-p2')).toBe(registry.default)
      expect(log).toHaveBeenCalledWith(expect.stringContaining('session lookup failed on test-p2'), expect.any(Error))
    } finally {
      registry.forget('only-p2')
      registry.forget('both')
      registry.forget('err-p2')
      registry.log = prevLog
    }
  })
})
