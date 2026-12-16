import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { agyQuota, claudeQuota, gatewayQuota, QuotaCache } from './accountQuota.js'

it('reuses account quota for 15 minutes', async () => {
  vi.useFakeTimers()
  try {
    const cache = new QuotaCache()
    const load = vi.fn(async () => ({ windows: [{ remaining: 70, minutes: 300 }] }))
    await cache.read('account', false, load)
    vi.advanceTimersByTime(899_999)
    await cache.read('account', false, load)
    expect(load).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    await cache.read('account', false, load)
    expect(load).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it('reads separate AGY model groups, including an exhausted window', () => {
  const data = agyQuota({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Orchestrator (Neon), Gemini 4',
            buckets: [{ window: 'weekly', remaining_fraction: 0.76 }],
          },
          { name: 'Claude', buckets: [{ window: '5h', remaining_fraction: 0 }] },
        ],
      },
    },
  })
  expect(data?.windows).toMatchObject([
    { remaining: 76, models: ['Orchestrator (Neon)', 'Gemini 4'] },
    { remaining: 0 },
  ])
})

it('distinguishes native utilization, gateway limits and usage without a cap', () => {
  expect(claudeQuota({ five_hour: { utilization: 33, resets_at: null } })?.windows[0].remaining).toBe(67)
  expect(
    gatewayQuota({ subscription: { monthly_limit_usd: 40, monthly_usage_usd: 10 } }, 'test')?.windows[0].remaining,
  ).toBe(75)
  expect(gatewayQuota({ subscription: { daily_limit_usd: null, daily_usage_usd: 2 } }, 'test')).toMatchObject({
    windows: [],
    details: ['今日已用 $2.00'],
  })
})

it('coalesces requests and discards results from the previous provider', async () => {
  const cache = new QuotaCache()
  const load = vi.fn(async () => ({ windows: [{ remaining: 50 }] }))
  await Promise.all([cache.read('a', false, load), cache.read('a', true, load)])
  expect(load).toHaveBeenCalledTimes(1)
  const old = cache.read('a', true, load)
  await cache.read('b', false, async () => null)
  expect(await old).toBeNull()
})

it('uses the specified proxy for gateway usage and does not bypass a failing proxy', async () => {
  const proxy = createServer()
  const targets: string[] = []
  proxy.on('connect', (req, socket) => {
    targets.push(req.url ?? '')
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  try {
    const addr = proxy.address()
    if (!addr || typeof addr === 'string') throw new Error()
    const data = await new QuotaCache().gateway(
      'https://gateway.invalid/v1',
      'example',
      { HTTPS_PROXY: 'http://127.0.0.1:' + addr.port, NO_PROXY: '' },
      false,
    )
    expect(data).toBeNull()
    expect(targets).toEqual(['gateway.invalid:443'])
  } finally {
    proxy.close()
  }
})
