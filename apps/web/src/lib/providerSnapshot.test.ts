import { afterEach, expect, it, vi } from 'vitest'
import { api, getRunnerApi } from './api'
import {
  clearProviderSnapshot,
  clearProviderSnapshots,
  getProviderSnapshot,
  readProviderSnapshot,
} from './providerSnapshot'

const result = { data: [], default: null }

afterEach(() => {
  clearProviderSnapshots()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('reuses concurrent and fresh provider reads, with an explicit refresh and expiry', async () => {
  vi.useFakeTimers()
  const fetch = vi.spyOn(api, 'providers').mockResolvedValue(result)
  const pending = readProviderSnapshot()
  expect(readProviderSnapshot()).toBe(pending)
  await pending
  expect(getProviderSnapshot()).toBe(result)
  expect(await readProviderSnapshot()).toBe(result)
  expect(fetch).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(15_001)
  expect(getProviderSnapshot()).toBeUndefined()
  await readProviderSnapshot()
  await readProviderSnapshot(true)
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('discards pending responses when provider configuration or authentication changes', async () => {
  vi.spyOn(api, 'providers').mockResolvedValue(result)
  const pending = readProviderSnapshot()
  clearProviderSnapshot()
  await pending
  expect(getProviderSnapshot()).toBeUndefined()
})

it('isolates concurrent provider metadata and refreshes by runner', async () => {
  const windows = vi.spyOn(getRunnerApi('windows'), 'providers').mockResolvedValue({ data: [], default: 'codex' })
  const linux = vi.spyOn(getRunnerApi('linux'), 'providers').mockResolvedValue({ data: [], default: 'claude' })
  await Promise.all([readProviderSnapshot(false, 'windows'), readProviderSnapshot(false, 'linux')])
  expect(getProviderSnapshot('windows')?.default).toBe('codex')
  expect(getProviderSnapshot('linux')?.default).toBe('claude')
  clearProviderSnapshot('windows')
  await Promise.all([readProviderSnapshot(false, 'windows'), readProviderSnapshot(false, 'linux')])
  expect(windows).toHaveBeenCalledTimes(2)
  expect(linux).toHaveBeenCalledTimes(1)
})
