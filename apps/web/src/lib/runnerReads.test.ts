import { expect, it, vi } from 'vitest'
import { runnerRead } from './runnerReads'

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
  await expect(runnerRead('failed', null, unavailable)).rejects.toThrow('runner_read_backoff')
  expect(unavailable).toHaveBeenCalledTimes(2)
  expect(await runnerRead('ok', null, async () => 1)).toBe(1)
})
