import type { ModelInfo } from '@aiveos/protocol'
import { expect, it, vi } from 'vitest'
import { clearProviderModels, readProviderModels } from './modelCache.js'

const original = [{ id: 'test', displayName: 'Test' }]

it('uses the original discovery time of a preloaded catalogue', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000_000)
  try {
    const listModels = vi.fn().mockResolvedValue(original)
    const provider = { id: 'opencode', modelsUpdatedAt: 2_800_001, listModels }
    expect((await readProviderModels(provider)).cacheTtlMs).toBe(1)
    clock.mockReturnValue(10_000_001)
    provider.modelsUpdatedAt = 10_000_001
    expect((await readProviderModels(provider)).cacheTtlMs).toBe(7_200_000)
    expect(listModels).toHaveBeenCalledTimes(2)
  } finally {
    clock.mockRestore()
  }
})

it('does not reuse a failed initial lookup or an in-flight result across configurations', async () => {
  const listModels = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce([{ id: 'new', displayName: 'New' }])
  const provider = { id: 'claude', listModels }
  await expect(readProviderModels(provider)).rejects.toThrow('offline')
  const previous = readProviderModels(provider)
  clearProviderModels(provider)
  await expect(previous).rejects.toThrow('configuration changed')
  expect((await readProviderModels(provider)).data[0].id).toBe('new')
  expect(listModels).toHaveBeenCalledTimes(3)
})

it('merges only the requested model effort and shares inspections, including a confirmed empty list', async () => {
  const listModels = vi.fn().mockResolvedValueOnce(original)
  const inspectModel = vi.fn().mockResolvedValueOnce({ ...original[0], efforts: [] })
  const provider = { id: 'antigravity', listModels, inspectModel }
  await readProviderModels(provider)
  await Promise.all([readProviderModels(provider, 'test'), readProviderModels(provider, 'test')])
  expect((await readProviderModels(provider, 'test')).data).toEqual([{ ...original[0], efforts: [] }])
  expect(listModels).toHaveBeenCalledTimes(1)
  expect(inspectModel).toHaveBeenCalledTimes(1)
})

it('ignores a late model inspection when the catalogue has been refreshed', async () => {
  let resolve!: (data: ModelInfo | null) => void
  const inspection = new Promise<ModelInfo | null>((done) => {
    resolve = done
  })
  const fresh = [{ ...original[0], efforts: ['high'] }]
  const listModels = vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(fresh)
  const inspectModel = vi.fn().mockReturnValueOnce(inspection)
  const provider = { id: 'antigravity', listModels, inspectModel }
  await readProviderModels(provider)
  const pending = readProviderModels(provider, 'test')
  await readProviderModels(provider, undefined, true)
  resolve({ ...original[0], efforts: ['low'] })
  expect((await pending).data).toEqual(fresh)
})
