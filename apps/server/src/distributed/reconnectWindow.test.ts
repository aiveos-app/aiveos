import { expect, it, vi } from 'vitest'
import { ReconnectWindow } from './reconnectWindow.js'
import { MAX_CHANNELS } from './wire.js'

it('shares one deadline across reads and fails fast outside the recovery window', async () => {
  vi.useFakeTimers()
  try {
    const window = new ReconnectWindow()
    await expect(window.wait()).rejects.toThrow('runner_offline')
    window.start()
    const first = expect(window.wait()).rejects.toThrow('runner_offline')
    vi.advanceTimersByTime(2900)
    window.start()
    const late = expect(window.wait()).rejects.toThrow('runner_offline')
    vi.advanceTimersByTime(100)
    await Promise.all([first, late])
    await expect(window.wait()).rejects.toThrow('runner_offline')
  } finally {
    vi.useRealTimers()
  }
})

it('bounds queued requests and frees slots when the browser cancels', async () => {
  const window = new ReconnectWindow()
  window.start()
  const controller = new AbortController()
  const cancelled = window.wait(controller.signal)
  const pending = Array.from({ length: MAX_CHANNELS - 1 }, () => window.wait())
  await expect(window.wait()).rejects.toThrow('runner_busy')
  controller.abort()
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  pending.push(window.wait())
  window.finish()
  await Promise.all(pending.map((read) => expect(read).rejects.toThrow('runner_offline')))
})
