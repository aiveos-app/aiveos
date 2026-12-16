import { expect, it, vi } from 'vitest'
import { runnerRead, runnerReady } from './runnerReads'

it('isolates saturated runners and removes cancelled waiters', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const hold = () => gate
  const pending = [runnerRead('slow', null, hold), runnerRead('slow', null, hold)]
  const controller = new AbortController()
  const read = vi.fn(async () => 42)
  const third = runnerRead('slow', controller.signal, read)
  expect(await runnerRead('fast', null, async () => 1)).toBe(1)
  expect(read).not.toHaveBeenCalled()
  controller.abort()
  await expect(third).rejects.toMatchObject({ name: 'AbortError' })
  release()
  await Promise.all(pending)
  expect(read).not.toHaveBeenCalled()
})

it('backs off after repeated unavailable responses without blocking other runners', async () => {
  const unavailable = vi.fn(async () => {
    throw Object.assign(new Error('offline'), { status: 503 })
  })
  for (let i = 0; i < 2; i++) await expect(runnerRead('failed', null, unavailable)).rejects.toThrow('offline')
  await expect(runnerRead('failed', null, unavailable)).rejects.toThrow('执行机暂时无响应')
  expect(unavailable).toHaveBeenCalledTimes(2)
  expect(await runnerRead('ok', null, async () => 1)).toBe(1)
  runnerReady('ok')
  await expect(runnerRead('failed', null, unavailable)).rejects.toMatchObject({ name: 'TimeoutError' })
  runnerReady('failed')
  expect(await runnerRead('failed', null, async () => 2)).toBe(2)
})

it('gives queued reads their full timeout independently across nine runners', async () => {
  vi.useFakeTimers()
  try {
    const slow = vi.fn(() => new Promise<number>((resolve) => setTimeout(() => resolve(1), 9000)))
    const pending = Array.from({ length: 9 }, (_, i) =>
      Array.from({ length: 3 }, () => runnerRead('runner-' + i, null, slow)),
    ).flat()
    expect(slow).toHaveBeenCalledTimes(18)
    await vi.advanceTimersByTimeAsync(18000)
    expect(await Promise.all(pending)).toHaveLength(27)
    expect(slow).toHaveBeenCalledTimes(27)
  } finally {
    vi.useRealTimers()
  }
})

it('retries a stalled discovery once with a new signal, never after a switch cancellation', async () => {
  vi.useFakeTimers()
  try {
    const read = vi.fn(async (_signal: AbortSignal) => 42).mockImplementationOnce(() => new Promise(() => {}))
    const result = runnerRead('stalled', null, read)
    await vi.advanceTimersByTimeAsync(12000)
    expect(await result).toBe(42)
    expect(read.mock.calls[0][0].aborted).toBe(true)
    expect(read.mock.calls[1][0].aborted).toBe(false)
    const c = new AbortController()
    const next = runnerRead('stalled', c.signal, read)
    c.abort()
    await expect(next).rejects.toMatchObject({ name: 'AbortError' })
    expect(read).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})
