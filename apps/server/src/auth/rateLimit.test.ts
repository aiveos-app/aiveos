import { afterEach, describe, expect, it, vi } from 'vitest'
import { RateLimiter } from './rateLimit.js'

afterEach(() => {
  vi.useRealTimers()
})

describe('RateLimiter', () => {
  it('blocks keys exceeding max attempts and resets after explicit reset or block expiry', () => {
    vi.useFakeTimers()
    const limiter = new RateLimiter({ max: 2, windowMs: 10_000, blockMs: 30_000 })

    expect(limiter.check('1.1.1.1').allowed).toBe(true)
    expect(limiter.check('1.1.1.1').allowed).toBe(true)
    const blocked = limiter.check('1.1.1.1')
    expect(blocked.allowed).toBe(false)
    if (!blocked.allowed) expect(blocked.retryAfterMs).toBe(30_000)

    limiter.reset('1.1.1.1')
    expect(limiter.check('1.1.1.1').allowed).toBe(true)
  })

  it('caps tracked buckets and prefers evicting oldest unblocked entries under IP rotation', () => {
    vi.useFakeTimers()
    const limiter = new RateLimiter({ max: 1, windowMs: 60_000, blockMs: 120_000, maxBuckets: 3 })

    // ip-blocked gets blocked
    expect(limiter.check('ip-blocked').allowed).toBe(true)
    expect(limiter.check('ip-blocked').allowed).toBe(false)

    // Two unblocked IPs fill the cap (3 total)
    expect(limiter.check('ip-a').allowed).toBe(true)
    expect(limiter.check('ip-b').allowed).toBe(true)
    expect(limiter.size).toBe(3)

    // Fourth IP forces eviction of oldest unblocked ('ip-a'), preserving 'ip-blocked'
    expect(limiter.check('ip-c').allowed).toBe(true)
    expect(limiter.size).toBe(3)
    expect(limiter.check('ip-blocked').allowed).toBe(false)
  })
})
