import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunnerSocket } from './runtime'
import { watchWorkbenchSocket } from './workbenchHandoff'

function createLink() {
  const link: RunnerSocket = {
    readyState: WebSocket.OPEN,
    onclose: null,
    onerror: null,
    onmessage: null,
    send: vi.fn(),
    close: vi.fn(),
  }
  return {
    link,
    receive(message: object) {
      link.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }))
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('workbench connection handoff', () => {
  it('waits for command confirmation before replacing an active session', () => {
    const { link, receive } = createLink()
    const socket = watchWorkbenchSocket('/ws', link)
    receive({ type: 'hello' })
    socket.send('{"type":"startTurn","clientRequestId":"pending"}')
    socket.retire()
    vi.advanceTimersByTime(250)
    expect(link.close).not.toHaveBeenCalled()
    receive({ type: 'ack', requestId: 'pending' })
    vi.advanceTimersByTime(0)
    expect(link.close).toHaveBeenCalledWith(1012, 'runner_transport_upgraded')
    expect(link.send).toHaveBeenCalledTimes(1)
  })

  it('confirms any additional terminal input before closing the old socket', () => {
    const { link, receive } = createLink()
    const switchLink = vi.fn()
    const socket = watchWorkbenchSocket('/ws/terminal?sessionId=existing', link, () => true, switchLink)
    const message = vi.fn()
    socket.onmessage = message
    receive({ type: 'ready' })
    socket.send('{"type":"ping"}')
    socket.retire()
    vi.advanceTimersByTime(250)
    socket.send('{"type":"input","data":"ls"}')
    receive({ type: 'pong' })
    receive({ type: 'pong' })
    expect(message).toHaveBeenCalledTimes(2)
    expect(switchLink).not.toHaveBeenCalled()
    vi.advanceTimersByTime(250)
    expect(link.send).toHaveBeenLastCalledWith('{"type":"ping"}')
    receive({ type: 'pong' })
    expect(switchLink).toHaveBeenCalledOnce()
    expect(message).toHaveBeenCalledTimes(2)
  })

  it('keeps the existing connection when the preferred link fails during handoff', () => {
    const { link, receive } = createLink()
    let preferredAvailable = true
    const socket = watchWorkbenchSocket('/ws', link, () => preferredAvailable)
    receive({ type: 'hello' })
    socket.retire()
    preferredAvailable = false
    vi.advanceTimersByTime(0)
    expect(link.close).not.toHaveBeenCalled()
    preferredAvailable = true
    socket.retire()
    vi.advanceTimersByTime(0)
    expect(link.close).toHaveBeenCalledOnce()
  })
})
