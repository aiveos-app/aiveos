import { EventEmitter } from 'node:events'
import { WebSocket } from 'ws'
import { afterEach, expect, it, vi } from 'vitest'
import { PeerLeases } from './peerLease.js'

afterEach(() => {
  vi.useRealTimers()
})

function control(leases: PeerLeases) {
  const socket = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, ping: vi.fn() })
  leases.bind(socket as unknown as WebSocket)
  socket.emit('open')
  return socket
}

it.each([
  [300_000, 30_000],
  [60_000, 15_000],
])('expires after %i ms even with delayed or replayed pongs', (ttl, interval) => {
  vi.useFakeTimers()
  const leases = new PeerLeases(ttl, interval)
  const socket = control(leases)
  const close = vi.fn(() => leases.remove('peer'))
  leases.start('peer', close)
  const challenge = socket.ping.mock.calls[0][0]
  socket.emit('pong', challenge)
  expect(leases.valid('peer')).toBe(false)
  vi.advanceTimersByTime(500)
  socket.emit('pong', challenge.replace('lease:', 'grant:'))
  expect(leases.valid('peer')).toBe(true)
  socket.emit('close')
  vi.advanceTimersByTime(ttl - 501)
  socket.emit('pong', challenge.replace('lease:', 'grant:'))
  expect(close).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(close).toHaveBeenCalledOnce()
})

it('revalidates over the replacement control socket and closes on denial', () => {
  vi.useFakeTimers()
  const leases = new PeerLeases(60_000, 15_000)
  const first = control(leases)
  const close = vi.fn(() => leases.remove('peer'))
  leases.start('peer', close)
  first.emit('pong', first.ping.mock.calls[0][0].replace('lease:', 'grant:'))
  first.emit('close')
  vi.advanceTimersByTime(45_000)
  const next = control(leases)
  next.emit('pong', next.ping.mock.calls[0][0].replace('lease:', 'grant:'))
  vi.advanceTimersByTime(16_000)
  expect(leases.valid('peer')).toBe(true)
  next.emit('pong', next.ping.mock.calls[1][0].replace('lease:', 'deny:'))
  expect(close).toHaveBeenCalledOnce()
  expect(leases.valid('peer')).toBe(false)
})
