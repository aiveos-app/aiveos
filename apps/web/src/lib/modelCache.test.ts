import { afterEach, expect, it, vi } from 'vitest'
import { getRunnerApi } from './api'
import {
  cachedModels,
  clearModelCache,
  inspectModelEfforts,
  readModels,
  refreshModels,
  watchModels,
} from './modelCache'
import { setWorkbenchNamespace } from './runtime'
import { clearProviderSnapshot } from './providerSnapshot'

const data = [{ id: 'test', displayName: 'Test', efforts: ['high'] }]
afterEach(() => {
  clearModelCache()
  setWorkbenchNamespace('')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('shares concurrent model requests, refreshes on demand or expiry and retains stale models', async () => {
  vi.useFakeTimers()
  const load = vi.fn(async () => ({ data }))
  const read = (force = false) => readModels('local', 'codex', load, force)
  const first = read()
  expect(read()).toBe(first)
  await first
  await read()
  expect(load).toHaveBeenCalledTimes(1)
  await read(true)
  expect(load).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(7_199_999)
  await read()
  expect(load).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1)
  load.mockRejectedValueOnce(new Error('offline'))
  await expect(read()).rejects.toThrow('offline')
  expect(cachedModels('local', 'codex')).toEqual(data)
  load.mockResolvedValueOnce({ data: [] })
  expect(await read()).toEqual(data)
})

it('isolates runners and agents and ignores late responses after a profile change', async () => {
  await readModels('other', 'codex', async () => ({ data }))
  expect(cachedModels('local', 'codex')).toEqual([])
  expect(cachedModels('other', 'claude')).toEqual([])
  const pending = readModels('local', 'codex', async () => ({ data }))
  clearProviderSnapshot('local')
  expect(await pending).toEqual([])
  expect(cachedModels('local', 'codex')).toEqual([])
  expect(cachedModels('other', 'codex')).toEqual(data)
})

it('shares manual refreshes and reports a failed pull while keeping open pickers usable', async () => {
  const api = getRunnerApi('local')
  const next = [{ id: 'new', displayName: 'New', efforts: ['max'], defaultEffort: 'max' }]
  const load = vi
    .spyOn(api, 'models')
    .mockResolvedValueOnce({ data })
    .mockResolvedValueOnce({ data: next })
    .mockResolvedValueOnce({ data, stale: true })
    .mockResolvedValueOnce({ data: [] })
  const listener = vi.fn()
  const stop = watchModels('local', 'codex', listener)
  try {
    expect(listener).toHaveBeenLastCalledWith([], true)
    await Promise.all([refreshModels('local', 'codex'), refreshModels('local', 'codex')])
    expect(load).toHaveBeenCalledTimes(2)
    expect(load).toHaveBeenLastCalledWith('codex', undefined, true)
    expect(listener).toHaveBeenLastCalledWith(next, false, undefined)
    await expect(refreshModels('local', 'codex')).rejects.toThrow()
    await expect(refreshModels('local', 'codex')).rejects.toThrow()
    expect(listener).toHaveBeenLastCalledWith(next, false, expect.any(Error))
    expect(await readModels('local', 'codex')).toEqual(next)
    expect(load).toHaveBeenCalledTimes(4)
  } finally {
    stop()
  }
})

it('shows expired models during a failed background refresh and respects the remaining Runner TTL', async () => {
  vi.useFakeTimers()
  const load = vi
    .spyOn(getRunnerApi('local'), 'models')
    .mockResolvedValueOnce({ data, cacheTtlMs: 1000 })
    .mockRejectedValueOnce(new Error('offline'))
  await readModels('local', 'claude')
  vi.advanceTimersByTime(999)
  await readModels('local', 'claude')
  expect(load).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(1)
  const listener = vi.fn()
  const stop = watchModels('local', 'claude', listener)
  try {
    expect(listener).toHaveBeenCalledWith(data, false)
    await expect(readModels('local', 'claude')).rejects.toThrow('offline')
    expect(listener).toHaveBeenLastCalledWith(data, false, expect.any(Error))
    expect(load).toHaveBeenCalledTimes(2)
  } finally {
    stop()
  }
})

it('remembers on-demand Antigravity effort levels without extending the catalogue lifetime', async () => {
  vi.useFakeTimers()
  const agent = 'antigravity'
  const models = vi
    .spyOn(getRunnerApi('local'), 'models')
    .mockResolvedValueOnce({ data: [{ id: 'test', displayName: 'Test' }] })
    .mockResolvedValueOnce({ data })
    .mockResolvedValueOnce({ data: [{ ...data[0], efforts: [] }] })
  await readModels('local', agent)
  vi.advanceTimersByTime(7_199_999)
  const inspect = () => inspectModelEfforts('local', 'test')
  await Promise.all([inspect(), inspect()])
  await inspect()
  expect(models).toHaveBeenCalledTimes(2)
  expect(models).toHaveBeenLastCalledWith(agent, 'test')
  expect(cachedModels('local', agent)).toEqual(data)
  vi.advanceTimersByTime(1)
  await readModels('local', agent)
  await inspect()
  expect(models).toHaveBeenCalledTimes(3)
  expect(cachedModels('local', agent)[0].efforts).toEqual([])
})

it('isolates workbench accounts and invalidates only the agent whose settings changed', async () => {
  const load = async () => ({ data })
  setWorkbenchNamespace('account-one')
  await readModels('local', 'opencode', load)
  await readModels('local', 'codex', load)
  setWorkbenchNamespace('account-two')
  expect(cachedModels('local', 'opencode')).toEqual([])
  setWorkbenchNamespace('account-one')
  clearProviderSnapshot('local', 'codex')
  expect(cachedModels('local', 'codex')).toEqual([])
  expect(cachedModels('local', 'opencode')).toEqual(data)
})
