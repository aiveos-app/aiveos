import { afterEach, expect, it, vi } from 'vitest'
import { CodexQuota } from './quota.js'

afterEach(() => {
  vi.useRealTimers()
})

it('coalesces requests, prefers the Codex bucket and expires at the earliest reset', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(100000)
  const fetch = vi.fn(async () => ({
    rateLimits: { primary: { usedPercent: 99 } },
    rateLimitsByLimitId: {
      codex: {
        primary: { usedPercent: 22, windowDurationMins: 300, resetsAt: 200 },
        secondary: { usedPercent: 100, windowDurationMins: 10080 },
      },
    },
  }))
  const cache = new CodexQuota(fetch)
  const [first, second] = await Promise.all([cache.read(false), cache.read(true)])
  expect(first).toEqual(second)
  expect(first?.windows).toEqual([
    { remaining: 78, minutes: 300, resetsAt: 200000 },
    { remaining: 0, minutes: 10080 },
  ])
  await cache.read(false)
  expect(fetch).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(100000)
  await cache.read(false)
  expect(fetch).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(899_999)
  await cache.read(false)
  expect(fetch).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1)
  await cache.read(false)
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('keeps pushed account data on failure, backs off and allows manual refresh', async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ rateLimits: { primary: { usedPercent: 5 } } })
  const cache = new CodexQuota(fetch)
  cache.update({ primary: { usedPercent: 35 } })
  cache.update({ limitId: 'other', primary: { usedPercent: 80 } })
  expect(await cache.read(true)).toMatchObject({ stale: true, windows: [{ remaining: 65 }] })
  await cache.read(false)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect((await cache.read(true))?.windows[0].remaining).toBe(95)
})

it('discards a pending response after an account switch', async () => {
  const cache = new CodexQuota(async () => ({ rateLimits: { primary: { usedPercent: 30 } } }))
  const pending = cache.read(false)
  cache.clear()
  expect(await pending).toBeNull()
})
