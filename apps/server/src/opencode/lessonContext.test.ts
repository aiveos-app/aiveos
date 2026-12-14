import { afterEach, expect, it, vi } from 'vitest'
import { OpencodeClient, OpencodeHttpError } from './client.js'
import { OpencodeProvider } from './OpencodeProvider.js'
import { OpencodeService } from './server.js'

const sessionId = 'ses_test'
const entryPath = `/api/experimental/session/${sessionId}/instructions/entries/aiveos.lessons`
const promptPath = `/api/session/${sessionId}/prompt`
const lessonContext = 'Reference only. Apply the existing acceptance criteria when relevant.'

afterEach(() => vi.restoreAllMocks())

async function setup(fault?: 'unsupported' | 'prompt' | 'lost-response') {
  vi.spyOn(OpencodeService.prototype, 'ensure').mockResolvedValue('http://127.0.0.1:12345')
  vi.spyOn(OpencodeService.prototype, 'mode', 'get').mockReturnValue('managed')
  vi.spyOn(OpencodeService.prototype, 'stop').mockResolvedValue(undefined)
  const calls: { method: string; path: string; body: unknown }[] = []
  let delivered:
    | { id: string; type: 'user'; time: { created: number }; text: string; metadata: Record<string, unknown> }
    | undefined
  let stream: ((frame: unknown) => void) | undefined
  let defaultQueries = 0
  vi.spyOn(OpencodeClient.prototype, 'streamEvents').mockImplementation((onFrame, signal, onOpen) => {
    stream = onFrame
    onOpen?.()
    return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
  })
  vi.spyOn(OpencodeClient.prototype, 'request').mockImplementation(
    async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      calls.push({ method, path, body })
      if (path === '/api/model?types=chat') return { data: [{ modelID: 'fixture', providerID: 'fixture' }] } as T
      if (path.startsWith('/api/model/default?')) {
        return { data: { providerID: 'fixture', modelID: 'global-default' } } as T
      }
      if (path.startsWith('/api/agent/build?')) {
        if (++defaultQueries === 1) throw new OpencodeHttpError(method, path, 404, '')
        return { data: { model: { providerID: 'fixture', id: 'build-default', variant: 'high' } } } as T
      }
      if (path.startsWith(`/api/session/${sessionId}/message?`)) {
        return { data: delivered ? [delivered] : [], cursor: { next: null } } as T
      }
      if (method === 'GET') return { data: [] } as T
      if (method === 'PUT' && fault === 'unsupported') throw new OpencodeHttpError(method, path, 404, '')
      if (path === promptPath) {
        if (fault === 'prompt') throw new Error('prompt failed')
        if (fault === 'lost-response') {
          const payload = body as { text: string; metadata: Record<string, unknown> }
          const item = { id: 'msg_test', type: 'user', delivery: 'queue', time: { created: 1 }, payload }
          delivered = { id: item.id, type: 'user', time: item.time, ...payload }
          stream?.({
            id: 'enqueued',
            type: 'session.inbox.enqueued',
            created: 1,
            data: { sessionID: sessionId, inboxID: item.id, item },
          })
          throw new Error('HTTP response lost')
        }
        return { data: { id: 'msg_test', payload: body, time: { created: 1 } } } as T
      }
      return undefined as T
    },
  )
  const provider = new OpencodeProvider({ workspaceRoots: [process.cwd()], port: 12345, onLog: () => undefined })
  await provider.start()
  return {
    provider,
    calls: () => calls.filter((call) => call.path === entryPath || call.path === promptPath),
    complete: () =>
      stream?.({ id: 'ev_test', type: 'session.execution.succeeded', created: 2, data: { sessionID: sessionId } }),
  }
}

it('waits for the location to load and uses the build agent model and variant before the global default', async () => {
  const { provider } = await setup()
  try {
    await expect(provider.resolveDefaultModel(process.cwd())).resolves.toEqual({
      model: 'fixture/build-default',
      effort: 'high',
    })
  } finally {
    await provider.stop()
  }
})

it('matches a lost HTTP response to the inbox event and persisted dispatch id', async () => {
  const { provider, calls } = await setup('lost-response')
  const accept = vi.fn()
  try {
    await expect(
      provider.startTurn(sessionId, [{ type: 'text', text: 'Continue' }], {
        dispatchId: 'same-conversation-send',
        handoffContext: 'Historical messages',
        onDispatchAccepted: accept,
      }),
    ).rejects.toThrow('HTTP response lost')
    expect(accept).toHaveBeenCalledExactlyOnceWith('oc:turn:msg_test')
    expect(calls()).toEqual([expect.objectContaining({ method: 'POST', path: promptPath })])
    await expect(provider.findDispatchedTurn(sessionId, 'same-conversation-send')).resolves.toEqual({
      turnId: 'oc:turn:msg_test',
    })
    await expect(provider.findDispatchedTurn(sessionId, 'different-send')).resolves.toBeNull()
  } finally {
    await provider.stop()
  }
})

it('sets and removes a session-scoped reference around the original queued prompt', async () => {
  const { provider, calls, complete } = await setup()
  try {
    expect(provider.supportsLessonContext).toBe(true)
    await provider.startTurn(sessionId, [{ type: 'text', text: 'Begin the task' }], { lessonContext })
    expect(calls()).toEqual([
      { method: 'PUT', path: entryPath, body: { value: { reference: lessonContext } } },
      { method: 'POST', path: promptPath, body: { text: 'Begin the task', delivery: 'queue' } },
    ])
    complete()
    await provider.startTurn(sessionId, [{ type: 'text', text: 'Continue the task' }])
    expect(calls().slice(2)).toEqual([
      { method: 'DELETE', path: entryPath, body: undefined },
      { method: 'POST', path: promptPath, body: { text: 'Continue the task', delivery: 'queue' } },
    ])
  } finally {
    await provider.stop()
  }
})

it('still queues the original prompt when the native Lessons endpoint is unavailable', async () => {
  const { provider, calls } = await setup('unsupported')
  try {
    await provider.startTurn(sessionId, [{ type: 'text', text: 'Begin the task' }], { lessonContext })
    expect(calls().map(({ method }) => method)).toEqual(['PUT', 'POST'])
    expect(calls()[1].body).toEqual({ text: 'Begin the task', delivery: 'queue' })
  } finally {
    await provider.stop()
  }
})

it('removes the native reference when sending the first prompt fails', async () => {
  const { provider, calls } = await setup('prompt')
  try {
    await expect(
      provider.startTurn(sessionId, [{ type: 'text', text: 'Begin the task' }], { lessonContext }),
    ).rejects.toThrow('prompt failed')
    expect(calls().map(({ method }) => method)).toEqual(['PUT', 'POST', 'DELETE'])
  } finally {
    await provider.stop()
  }
})
