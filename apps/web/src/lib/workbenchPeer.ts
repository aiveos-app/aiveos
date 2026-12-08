import { connectFramedChannel } from '@aiveos/protocol/hosted'
import { ApiError } from './api'
import type { RunnerSocket } from './runtime'
import { watchWorkbenchSocket } from './workbenchHandoff'

export { watchWorkbenchSocket, type WorkbenchSocket } from './workbenchHandoff'

interface Frame {
  type: string
  id: string
  status?: number
  headers?: Record<string, string>
  body?: string
  error?: string
}

export interface WorkbenchPeer {
  send(frame: object): boolean
  receive(id: string, handler: (frame: Frame) => void, retire?: () => void): void
  release(id: string): void
  tryUpload<T>(
    send: (peer: RTCPeerConnection, disconnected: AbortSignal) => Promise<T> | undefined,
  ): Promise<T> | undefined
  close(): void
  fail(reason: string): void
  retire(): void
  resume(): void
  readonly retiring: boolean
  readonly closed: boolean
}

export function bindWorkbenchPeer(
  peer: RTCPeerConnection,
  channel: RTCDataChannel,
  close: (reason?: string) => void,
): WorkbenchPeer {
  const receivers = new Map<string, { handler: (frame: Frame) => void; retire?: () => void }>()
  const disconnected = new AbortController()
  let retiring = false
  let uploads = 0
  channel.binaryType = 'arraybuffer'

  const transport = connectFramedChannel(
    {
      get readyState() {
        return channel.readyState
      },
      get bufferedAmount() {
        return channel.bufferedAmount
      },
      set bufferedAmountLowThreshold(amount: number) {
        channel.bufferedAmountLowThreshold = amount
      },
      send: (bytes) => channel.send(bytes),
      close: () => channel.close(),
      onOpen: (fn) => channel.addEventListener('open', fn),
      onClose: (fn) => channel.addEventListener('close', fn),
      onDrain: (fn) => channel.addEventListener('bufferedamountlow', fn),
      onMessage: (fn) => channel.addEventListener('message', (message) => fn(message.data)),
    },
    (raw) => {
      const frame: Frame = JSON.parse(raw)
      receivers.get(frame.id)?.handler(frame)
    },
    () => close(),
  )

  function closeWhenIdle() {
    if (retiring && receivers.size === 0 && uploads === 0) close()
  }

  return {
    send: transport.send,
    receive: (id, handler, onRetire) => receivers.set(id, { handler, retire: onRetire }),
    release(id) {
      receivers.delete(id)
      closeWhenIdle()
    },
    tryUpload(send) {
      if (disconnected.signal.aborted || retiring) return
      const result = send(peer, disconnected.signal)
      if (!result) return
      uploads++
      return result.finally(() => {
        uploads--
        closeWhenIdle()
      })
    },
    close: () => close(),
    fail(reason) {
      if (disconnected.signal.aborted) return
      disconnected.abort(new ApiError(reason, 503, reason))
      const pending = [...receivers.values()]
      receivers.clear()
      for (const { handler } of pending) handler({ type: 'failure', id: '', error: reason })
    },
    retire() {
      retiring = true
      for (const receiver of receivers.values()) receiver.retire?.()
      closeWhenIdle()
    },
    resume() {
      retiring = false
    },
    get retiring() {
      return retiring
    },
    get closed() {
      return disconnected.signal.aborted
    },
  }
}

export async function getWorkbenchPeerStats(peer: RTCPeerConnection) {
  const stats = await peer.getStats()
  const entries = Array.from(stats.values())
  const transport = entries.find((entry) => entry.type === 'transport' && entry.selectedCandidatePairId)
  const pair: RTCIceCandidatePairStats | undefined = transport
    ? stats.get(transport.selectedCandidatePairId)
    : entries.find((entry) => entry.type === 'candidate-pair' && entry.nominated && entry.state === 'succeeded')
  if (pair?.state !== 'succeeded') return
  const local = stats.get(pair.localCandidateId)?.candidateType
  const remote = stats.get(pair.remoteCandidateId)?.candidateType
  if (!local || !remote) return
  const mode = local === 'relay' || remote === 'relay' ? 'relay' : 'direct'
  const seconds = pair.currentRoundTripTime
  const latencyMs =
    typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined
  return { mode, latencyMs, pairId: pair.id } as const
}

interface DirectStats {
  pairId: string
  connectedSince: number
  latencyMs?: number
}

export async function waitForWorkbenchPeerStability(
  peer: WorkbenchPeer,
  readStats: () => Promise<DirectStats | undefined>,
  signal: AbortSignal,
  canContinue: () => boolean = () => true,
) {
  let pairId: string | undefined
  let stableSince = 0
  for (let sample = 0; sample < 16; sample++) {
    if (signal.aborted || peer.closed || !canContinue()) return
    const stats = await readStats()
    const now = performance.now()
    // A connected peer can still change pairs during ICE nomination.
    if (!stats || stats.pairId !== pairId || stats.connectedSince > stableSince) {
      pairId = stats?.pairId
      stableSince = now
    }
    if (stats && now - stableSince >= 5000) {
      const response = await requestWorkbenchPeer(peer, '/api/features', { signal }, 5000)
      if (!response.ok) return
      const confirmed = await readStats()
      if (confirmed && confirmed.pairId === pairId && confirmed.connectedSince <= stableSince) {
        if (!signal.aborted && !peer.closed && canContinue()) return confirmed
        return
      }
      pairId = undefined
    }
    await waitForNextSample(signal)
  }
}

function waitForNextSample(signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = window.setTimeout(done, 1000)
    signal.addEventListener('abort', done, { once: true })
  })
}

function frameId() {
  // getRandomValues also works on a plain HTTP LAN origin.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function encode(value: string) {
  const bytes = new TextEncoder().encode(value)
  let raw = ''
  for (let offset = 0; offset < bytes.length; offset += 8192)
    raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(raw)
}

function decode(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0))
}

export async function requestWorkbenchPeer(peer: WorkbenchPeer, path: string, init: RequestInit, timeout = 180_000) {
  init.signal?.throwIfAborted()
  const id = frameId()
  return new Promise<Response>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      init.signal?.removeEventListener('abort', abort)
      peer.release(id)
    }
    const fail = (error: unknown) => {
      cleanup()
      reject(error)
    }
    const abort = () => {
      peer.send({ type: 'close', id })
      fail(init.signal?.reason ?? new Error('runner_request_cancelled'))
    }
    const timer = window.setTimeout(abort, timeout)
    init.signal?.addEventListener('abort', abort, { once: true })
    peer.receive(id, (frame) => {
      cleanup()
      if (frame.type !== 'response' || !frame.status) reject(new Error(frame.error ?? 'runner_request_failed'))
      else
        resolve(
          new Response(
            init.method === 'HEAD' || [204, 205, 304].includes(frame.status) ? null : decode(frame.body ?? ''),
            { status: frame.status, headers: frame.headers },
          ),
        )
    })
    if (
      !peer.send({
        type: 'http',
        id,
        path,
        method: init.method ?? 'GET',
        body: typeof init.body === 'string' ? encode(init.body) : undefined,
        range: new Headers(init.headers).get('range') ?? undefined,
      })
    )
      fail(new Error('runner_connection_closed'))
  })
}

export function openWorkbenchPeerSocket(connect: () => WorkbenchPeer | Promise<WorkbenchPeer>, path: string) {
  const id = frameId()
  let state: number = WebSocket.CONNECTING
  let peer: WorkbenchPeer | undefined
  const source: RunnerSocket & { close(code?: number, reason?: string): void } = {
    get readyState() {
      return state
    },
    onmessage: null,
    onclose: null,
    onerror: null,
    send(message) {
      if (state !== WebSocket.OPEN) return
      if (!peer?.send({ type: 'data', id, body: encode(message), binary: false })) finish(1013)
    },
    close(code: number = 1000, reason: string = '') {
      peer?.send({ type: 'close', id })
      finish(code, reason)
    },
  }
  const socket = watchWorkbenchSocket(path, source, () => peer?.retiring === true)

  function finish(code: number, reason = '') {
    if (state === WebSocket.CLOSED) return
    state = WebSocket.CLOSED
    peer?.release(id)
    source.onclose?.(new CloseEvent('close', { code, reason }))
  }

  void Promise.resolve()
    .then(connect)
    .then((connected) => {
      if (state === WebSocket.CLOSED) return
      peer = connected
      peer.receive(
        id,
        (frame) => {
          if (frame.type !== 'data') return finish(frame.type === 'close' ? 1000 : 1013, frame.error)
          const message = new TextDecoder().decode(decode(frame.body ?? ''))
          source.onmessage?.(new MessageEvent('message', { data: message }))
        },
        () => socket.retire(),
      )
      state = WebSocket.OPEN
      if (!peer.send({ type: 'open', id, path })) finish(1013)
      if (peer.retiring) socket.retire()
    })
    .catch((error: unknown) => {
      source.onerror?.(new Event('error'))
      finish(1013, error instanceof Error ? error.message : '')
    })
  return socket
}
