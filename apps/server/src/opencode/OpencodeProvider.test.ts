import { afterEach, expect, it, vi } from 'vitest'
import { OpencodeClient } from './client.js'
import { OpencodeProvider } from './OpencodeProvider.js'
import { OpencodeService } from './server.js'

afterEach(() => vi.restoreAllMocks())

it('caches variants for two hours and shares forced refreshes without discarding a good catalogue on failure', async () => {
  const start = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
  const ensure = vi.spyOn(OpencodeService.prototype, 'ensure').mockResolvedValue('http://127.0.0.1:12345')
  vi.spyOn(OpencodeService.prototype, 'stop').mockResolvedValue(undefined)
  vi.spyOn(OpencodeClient.prototype, 'streamEvents').mockImplementation((_onFrame, signal) => {
    return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
  })
  const catalogue = (id: string) => ({ data: [{ providerID: 'local', modelID: 'a', name: 'A', variants: [{ id }] }] })
  const fetchModels = vi
    .fn()
    .mockResolvedValueOnce(catalogue('low'))
    .mockResolvedValueOnce(catalogue('high'))
    .mockResolvedValueOnce(catalogue('max'))
    .mockResolvedValueOnce({ data: [] })
    .mockRejectedValueOnce(new Error('offline'))
  vi.spyOn(OpencodeClient.prototype, 'get').mockImplementation(async <T>(path: string): Promise<T> => {
    if (path === '/api/model?types=chat') return fetchModels()
    return { data: [] } as T
  })
  const provider = new OpencodeProvider({ workspaceRoots: [process.cwd()], port: 12345 })
  try {
    const first = await provider.listModels()
    expect(first).toMatchObject([{ id: 'local/a', efforts: ['default', 'low'] }])
    ensure.mockClear()
    clock.mockReturnValue(start + 7_199_999)
    expect(await provider.listModels()).toEqual(first)
    expect(ensure).not.toHaveBeenCalled()
    expect(fetchModels).toHaveBeenCalledOnce()
    clock.mockReturnValue(start + 7_200_000)
    expect(await provider.listModels()).toMatchObject([{ efforts: ['default', 'high'] }])
    const [updated, concurrent] = await Promise.all([
      provider.listModels(undefined, true),
      provider.listModels(undefined, true),
    ])
    expect(updated).toMatchObject([{ efforts: ['default', 'max'] }])
    expect(concurrent).toEqual(updated)
    expect(fetchModels).toHaveBeenCalledTimes(3)
    await expect(provider.listModels(undefined, true)).rejects.toThrow('no chat models')
    await expect(provider.listModels(undefined, true)).rejects.toThrow('offline')
    expect(await provider.listModels()).toEqual(updated)
    expect(fetchModels).toHaveBeenCalledTimes(5)
  } finally {
    await provider.stop()
  }
})
