import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ClientMessage, ServerMessage } from '@aiveos/protocol'
import { acquireRunnerSocket, getRunnerSocket } from './ws'
import { useColors } from './sessionColors'
import { clearSessionFavorites, useSessionFavorites } from './sessionFavorites'
import { clearSessionUnreadStores, isSessionUnread, useSessionUnreadStore } from './sessionUnread'

type SentMessage = ClientMessage & { clientRequestId?: string }

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static sockets: FakeWebSocket[] = []
  readonly sent: SentMessage[] = []
  readyState = FakeWebSocket.CONNECTING
  onmessage?: (event: { data: string }) => void
  onclose?: () => void

  constructor(readonly url: string) {
    FakeWebSocket.sockets.push(this)
  }

  open() {
    this.readyState = FakeWebSocket.OPEN
  }

  receive(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }

  close() {
    this.readyState = 3
    this.onclose?.()
  }

  send(value: string) {
    this.sent.push(JSON.parse(value))
  }
}

const releases: (() => void)[] = []

function connect(scope: string) {
  const release = acquireRunnerSocket(scope)
  releases.push(release)
  return release
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal('location', { protocol: 'https:', host: 'hub.test' })
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('window', { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval })
})

afterEach(async () => {
  for (const release of releases.splice(0)) release()
  await Promise.resolve()
  FakeWebSocket.sockets.length = 0
  vi.unstubAllGlobals()
  vi.useRealTimers()
  clearSessionFavorites()
  clearSessionUnreadStores()
})

it('rolls back rejected favorite edits and syncs favorites across broadcasts and reconnects', async () => {
  connect('favs')
  const [ws] = FakeWebSocket.sockets
  ws.open()
  ws.receive({
    type: 'hello',
    subscribed: [],
    sessionFavorites: [{ id: 's1', provider: 'codex', title: 'Initial', createdAt: 1, updatedAt: 1, favoritedAt: 100 }],
  })
  expect(useSessionFavorites.getState().supported.has('favs')).toBe(true)
  expect(
    useSessionFavorites
      .getState()
      .saved.get('favs')
      ?.map((f) => f.id),
  ).toEqual(['s1'])

  const result = getRunnerSocket('favs').setSessionFavorite('s2', {
    provider: 'claude',
    title: 'Second',
    createdAt: 2,
    updatedAt: 2,
  })
  expect(useSessionFavorites.getState().pending.size).toBe(1)
  ws.receive({ type: 'nack', requestId: ws.sent.at(-1)!.clientRequestId!, ok: false, error: 'disk full' })
  expect(await result).toBe(false)
  expect(useSessionFavorites.getState().pending.size).toBe(0)
  expect(
    useSessionFavorites
      .getState()
      .saved.get('favs')
      ?.map((f) => f.id),
  ).toEqual(['s1'])

  ws.receive({
    type: 'session.favorite',
    threadId: 's2',
    favorite: { id: 's2', provider: 'claude', title: 'Second', createdAt: 2, updatedAt: 2, favoritedAt: 200 },
  })
  expect(
    useSessionFavorites
      .getState()
      .saved.get('favs')
      ?.map((f) => f.id),
  ).toEqual(['s2', 's1'])

  ws.close()
  vi.advanceTimersByTime(500)
  const next = FakeWebSocket.sockets[1]
  next.open()
  next.receive({ type: 'hello', subscribed: [], sessionFavorites: [] })
  expect(useSessionFavorites.getState().saved.get('favs')).toEqual([])
})

it('rolls back rejected color edits and replaces stale colors on reconnect', async () => {
  connect('colors')
  const [ws] = FakeWebSocket.sockets
  ws.open()
  ws.receive({ type: 'hello', subscribed: [], sessionColors: { id: 'green' } })
  const result = getRunnerSocket('colors').setSessionColor('id', 'red')
  expect(useColors.getState().pending.size).toBe(1)
  ws.receive({ type: 'nack', requestId: ws.sent.at(-1)!.clientRequestId!, ok: false, error: 'write failed' })
  await result
  expect(useColors.getState().pending.size).toBe(0)
  expect(useColors.getState().saved.get('colors')?.get('id')).toBe('green')
  ws.close()
  vi.advanceTimersByTime(500)
  const next = FakeWebSocket.sockets[1]
  next.open()
  next.receive({ type: 'hello', subscribed: [], sessionColors: {} })
  expect(useColors.getState().saved.get('colors')?.size).toBe(0)
})

it('syncs session unread state across hello, live updates, setSessionUnread, and clearAll', async () => {
  connect('unread')
  const [ws] = FakeWebSocket.sockets
  ws.open()
  ws.receive({ type: 'hello', subscribed: [], sessionUnread: ['s1', 's2'] })
  expect(useSessionUnreadStore.getState().supported.has('unread')).toBe(true)
  expect(isSessionUnread('unread', 's1')).toBe(true)
  expect(isSessionUnread('unread', 's2')).toBe(true)

  const markRead = getRunnerSocket('unread').setSessionUnread('s1', false)
  expect(isSessionUnread('unread', 's1')).toBe(false)
  ws.receive({ type: 'ack', requestId: ws.sent.at(-1)!.clientRequestId!, ok: true })
  await markRead

  ws.receive({ type: 'session.unread', threadId: 's3', unread: true })
  expect(isSessionUnread('unread', 's3')).toBe(true)

  const clearSome = getRunnerSocket('unread').clearAllSessionUnread(['s2'])
  expect(isSessionUnread('unread', 's2')).toBe(false)
  expect(isSessionUnread('unread', 's3')).toBe(true)
  ws.receive({ type: 'session.unread.snapshot', threadIds: ['s3'] })
  ws.receive({ type: 'ack', requestId: ws.sent.at(-1)!.clientRequestId!, ok: true })
  await clearSome
  expect(isSessionUnread('unread', 's3')).toBe(true)
})

it('shares one connection per runner while keeping matching threads and command IDs isolated', async () => {
  const releaseWindows = connect('windows')
  const releaseOtherWindows = connect('windows')
  connect('linux')
  const [windowsTransport, linuxTransport] = FakeWebSocket.sockets
  expect(FakeWebSocket.sockets.map(({ url }) => url)).toEqual([
    'wss://hub.test/r/windows/ws',
    'wss://hub.test/r/linux/ws',
  ])

  const windows = getRunnerSocket('windows')
  const linux = getRunnerSocket('linux')
  windows.subscribe('shared')
  windows.subscribe('shared')
  linux.subscribe('shared')
  for (const transport of [windowsTransport, linuxTransport]) {
    transport.open()
    transport.receive({ type: 'hello', subscribed: [] })
    expect(transport.sent).toEqual([{ type: 'subscribe', threadId: 'shared' }])
  }

  const windowsResult = windows.answerApproval('approval-id', 'accept')
  const linuxResult = linux.answerApproval('approval-id', 'decline')
  const windowsRequest = windowsTransport.sent.at(-1)
  const linuxRequest = linuxTransport.sent.at(-1)
  expect(windowsRequest?.clientRequestId).toBe(linuxRequest?.clientRequestId)
  expect(windowsRequest).toMatchObject({ requestId: 'approval-id', decision: 'accept' })
  expect(linuxRequest).toMatchObject({ requestId: 'approval-id', decision: 'decline' })
  windowsTransport.receive({ type: 'ack', requestId: windowsRequest?.clientRequestId ?? '', ok: true, data: 'windows' })
  linuxTransport.receive({ type: 'ack', requestId: linuxRequest?.clientRequestId ?? '', ok: true, data: 'linux' })
  await expect(Promise.all([windowsResult, linuxResult])).resolves.toEqual(['windows', 'linux'])

  releaseWindows()
  windows.unsubscribe('shared')
  await Promise.resolve()
  expect(windows.state).toBe('open')
  expect(windowsTransport.sent).toHaveLength(2)
  windows.unsubscribe('shared')
  linux.unsubscribe('shared')
  expect(windowsTransport.sent.at(-1)).toEqual({ type: 'unsubscribe', threadId: 'shared' })
  releaseOtherWindows()
  await Promise.resolve()
  expect(windows.state).toBe('closed')
  expect(linux.state).toBe('open')
})

it('waits for the runner handshake and applies backoff to offline upgrades', () => {
  connect('offline')
  const runner = getRunnerSocket('offline')
  const [transport] = FakeWebSocket.sockets
  transport.open()
  expect(runner.state).toBe('connecting')
  transport.close()
  vi.advanceTimersByTime(500)
  expect(FakeWebSocket.sockets).toHaveLength(2)

  const retry = FakeWebSocket.sockets[1]
  retry.open()
  retry.close()
  vi.advanceTimersByTime(999)
  expect(FakeWebSocket.sockets).toHaveLength(2)
  vi.advanceTimersByTime(1)
  const restored = FakeWebSocket.sockets[2]
  restored.open()
  restored.receive({ type: 'hello', subscribed: [] })
  expect(runner.state).toBe('open')
})

it('retains the durable message id and target when sending again after reconnect', async () => {
  connect('conversation')
  const runner = getRunnerSocket('conversation')
  const [first] = FakeWebSocket.sockets
  first.open()
  first.receive({ type: 'hello', subscribed: [] })
  const command = {
    threadId: 'chat',
    clientMessageId: 'a6d849e8c56640978722ec0cde1d780f',
    input: [{ type: 'text' as const, text: '继续' }],
    target: { provider: 'codex', model: 'gpt-6' },
  }
  const pending = runner.sendConversationTurn(command)
  const rejection = expect(pending).rejects.toThrow('connection closed')
  first.close()
  await rejection
  vi.advanceTimersByTime(500)
  const second = FakeWebSocket.sockets[1]
  second.open()
  second.receive({ type: 'hello', subscribed: [] })
  const again = runner.sendConversationTurn(command)
  const originalRequest = first.sent.at(-1)
  const repeatedRequest = second.sent.at(-1)
  expect(repeatedRequest).toMatchObject({ type: 'conversation.send', ...command })
  expect(repeatedRequest?.clientRequestId).not.toBe(originalRequest?.clientRequestId)
  const accepted = { operationId: command.clientMessageId, status: 'queued' }
  second.receive({ type: 'ack', requestId: repeatedRequest?.clientRequestId ?? '', ok: true, data: accepted })
  await expect(again).resolves.toEqual(accepted)
})

it('recovers a silent handshake and ignores late messages from the previous socket', () => {
  connect('silent')
  const runner = getRunnerSocket('silent')
  const [first] = FakeWebSocket.sockets
  first.open()
  vi.advanceTimersByTime(8500)
  expect(FakeWebSocket.sockets).toHaveLength(2)
  first.receive({ type: 'hello', subscribed: [] })
  expect(runner.state).toBe('connecting')
  const second = FakeWebSocket.sockets[1]
  second.open()
  second.receive({ type: 'hello', subscribed: [] })
  expect(runner.state).toBe('open')
})

it('reconnects only the unresponsive runner even without a latency indicator', () => {
  connect('silent-peer')
  connect('healthy-peer')
  const [silent, healthy] = FakeWebSocket.sockets
  for (const socket of [silent, healthy]) {
    socket.open()
    socket.receive({ type: 'hello', subscribed: [] })
  }
  vi.advanceTimersByTime(20000)
  healthy.receive({ type: 'pong' })
  vi.advanceTimersByTime(12500)
  expect(silent.sent).toEqual([{ type: 'ping' }, { type: 'ping' }])
  expect(FakeWebSocket.sockets).toHaveLength(3)
  expect(FakeWebSocket.sockets[2].url).toBe(silent.url)
  expect(getRunnerSocket('healthy-peer').state).toBe('open')
})
