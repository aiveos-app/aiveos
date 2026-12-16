import { HOSTED_CHANNEL, HOSTED_FRAME_LIMIT } from '@aiveos/protocol/hosted'
import { ApiError, requestRunnerHttp } from './api'
import { runnerPath } from './runner'
import { openRunnerWebSocket, type WorkbenchRuntime } from './runtime'
import { waitForCandidates } from './uploadTransport'
import {
  bindWorkbenchPeer,
  getWorkbenchPeerStats,
  openWorkbenchPeerSocket,
  requestWorkbenchPeer,
  waitForWorkbenchPeerStability,
  watchWorkbenchSocket,
  type WorkbenchPeer,
} from './workbenchPeer'

const signalPath = '/api/workbench/peer'
const handshakeMs = 25_000
// Leave room for the Base64 body and the rest of the request frame.
const maxDirectBodyBytes = ((HOSTED_FRAME_LIMIT - 32 * 1024) * 3) / 4

type ForwardedSocket = ReturnType<typeof watchWorkbenchSocket>
type PeerAttempt = {
  controller?: AbortController
  retry?: number
  failures: number
  leaseId?: string
  link?: WorkbenchPeer
  latencyMs?: number
}

// A slow endpoint alone is not evidence of a dead data channel.
const checking = new WeakSet<WorkbenchPeer>()
function checkLink(peer: WorkbenchPeer) {
  if (peer.closed || checking.has(peer)) return
  checking.add(peer)
  void requestWorkbenchPeer(peer, '/api/features', {}, 4000)
    .catch(() => {
      if (!peer.closed && !document.hidden) peer.close()
    })
    .finally(() => checking.delete(peer))
}

const supportedRunners = new Set<string>()
const attempts = new Map<string, PeerAttempt>()
const forwardedSockets = new Map<string, Set<ForwardedSocket>>()
const listeners = new Set<() => void>()
let revision = 0

function changed() {
  revision++
  for (const listener of listeners) listener()
}

function availablePeer(scope: string) {
  const peer = attempts.get(scope)?.link
  return peer && !peer.closed ? peer : undefined
}

function stop(scope: string) {
  const attempt = attempts.get(scope)
  if (!attempt) return
  const wasActive = !!attempt.link
  attempts.delete(scope)
  window.clearTimeout(attempt.retry)
  attempt.controller?.abort()
  if (wasActive) changed()
}

function start(scope: string) {
  if (typeof RTCPeerConnection !== 'function' || !supportedRunners.has(scope) || attempts.has(scope)) return
  const attempt: PeerAttempt = { failures: 0 }
  attempts.set(scope, attempt)
  void probe(scope, attempt)
}

function retry(scope: string, attempt: PeerAttempt) {
  if (attempts.get(scope) !== attempt) return
  const delay = Math.min(2_000 * 2 ** Math.min(attempt.failures++, 5), 60_000)
  attempt.retry = window.setTimeout(() => void probe(scope, attempt), delay)
}

async function probe(scope: string, attempt: PeerAttempt) {
  const controller = new AbortController()
  const { signal } = controller
  attempt.controller = controller
  let rtc: RTCPeerConnection | undefined
  let peer: WorkbenchPeer | undefined
  let peerId: string | undefined
  let disconnected: number | undefined
  let connectedSince = 0
  const close = (reason = 'runner_connection_closed') => controller.abort(new Error(reason))
  const deadline = window.setTimeout(() => close('runner_connection_timeout'), handshakeMs)
  signal.addEventListener(
    'abort',
    () => {
      window.clearTimeout(deadline)
      window.clearTimeout(disconnected)
      const wasActive = attempt.link === peer && peer !== undefined
      if (wasActive) attempt.link = undefined
      peer?.fail(signal.reason instanceof Error ? signal.reason.message : 'runner_connection_closed')
      rtc?.close()
      if (peerId) {
        void requestRunnerHttp(scope, `${signalPath}/${encodeURIComponent(peerId)}`, {
          method: 'DELETE',
          keepalive: true,
        }).catch(() => {})
      }
      if (wasActive && attempts.get(scope) === attempt) changed()
      if (supportedRunners.has(scope)) retry(scope, attempt)
      else if (attempts.get(scope) === attempt) attempts.delete(scope)
    },
    { once: true },
  )

  try {
    const connection = new RTCPeerConnection()
    rtc = connection
    const channel = connection.createDataChannel(HOSTED_CHANNEL, { ordered: true })
    peer = bindWorkbenchPeer(connection, channel, close)
    connection.onconnectionstatechange = () => {
      if (signal.aborted) return
      const state = connection.connectionState
      if (state === 'disconnected') {
        disconnected ??= window.setTimeout(() => close('runner_ice_failed'), 2_000)
      } else {
        window.clearTimeout(disconnected)
        disconnected = undefined
        if (state === 'connected') connectedSince = performance.now()
        if (state === 'failed' || state === 'closed') close('runner_ice_failed')
      }
    }
    await connection.setLocalDescription(await connection.createOffer())
    await waitForCandidates(connection, signal)
    signal.throwIfAborted()
    const response = await requestRunnerHttp(scope, signalPath, {
      method: 'POST',
      body: JSON.stringify({ lease: 1, sdp: connection.localDescription?.sdp }),
      signal,
    })
    if (!response.ok) throw new Error('runner_signaling_failed')
    const answer = (await response.json()) as { id: string; sdp: string; lease?: number }
    if (typeof answer.id !== 'string' || typeof answer.sdp !== 'string') throw new Error('runner_signaling_failed')
    peerId = answer.id
    signal.throwIfAborted()
    await connection.setRemoteDescription({ type: 'answer', sdp: answer.sdp })

    const stable = await waitForWorkbenchPeerStability(
      peer,
      async () => {
        if (channel.readyState !== 'open' || connection.connectionState !== 'connected') return
        const stats = await getWorkbenchPeerStats(connection)
        if (stats?.mode === 'direct') return { ...stats, connectedSince }
      },
      signal,
    )
    signal.throwIfAborted()
    if (!stable) throw new Error('runner_probe_failed')
    window.clearTimeout(deadline)
    attempt.leaseId = answer.lease === 1 ? peerId : undefined
    attempt.link = peer
    attempt.latencyMs = stable.latencyMs
    attempt.failures = 0
    changed()
    for (const socket of forwardedSockets.get(scope) ?? []) socket.retire()
  } catch {
    close('runner_negotiation_failed')
  }
}

function openSocket(scope: string, path: string) {
  const peer = availablePeer(scope)
  if (peer) {
    const socket = openWorkbenchPeerSocket(() => peer, path)
    return Object.assign(socket, {
      onStall: () => {
        if (availablePeer(scope) === peer) peer.close()
      },
    })
  }
  const native = openRunnerWebSocket(scope, path)
  const socket = watchWorkbenchSocket(
    path,
    native,
    () => Boolean(availablePeer(scope)),
    () => {
      native.close(4000, 'runner_transport_upgraded')
    },
  )
  let sockets = forwardedSockets.get(scope)
  if (!sockets) {
    sockets = new Set()
    forwardedSockets.set(scope, sockets)
  }
  const tracked = sockets
  tracked.add(socket)
  native.addEventListener(
    'close',
    () => {
      tracked.delete(socket)
      if (!tracked.size) forwardedSockets.delete(scope)
    },
    { once: true },
  )
  start(scope)
  return socket
}

export const communityTransport: NonNullable<WorkbenchRuntime['transport']> = {
  async request(scope, path, init, management) {
    const pathname = path.split('?')[0]
    if (
      management ||
      pathname === '/api/files/download' ||
      pathname === '/api/files/video' ||
      pathname === '/api/files/uploads' ||
      pathname.startsWith('/api/files/uploads/')
    )
      return requestRunnerHttp(scope, path, init)
    start(scope)
    const peer = availablePeer(scope)
    if (!peer) return requestRunnerHttp(scope, path, init)
    const { body } = init
    if (body && (typeof body !== 'string' || new TextEncoder().encode(body).byteLength > maxDirectBodyBytes))
      return requestRunnerHttp(scope, path, init)
    try {
      return await requestWorkbenchPeer(peer, path, init)
    } catch (error) {
      if (init.signal?.reason?.name === 'TimeoutError') checkLink(peer)
      init.signal?.throwIfAborted()
      if (!peer.closed) throw error
      const method = init.method?.toUpperCase() ?? 'GET'
      if (method === 'GET' || method === 'HEAD') return requestRunnerHttp(scope, path, init)
      throw new ApiError('runner_request_failed_result_unknown', 503, 'runner_request_failed_result_unknown')
    }
  },
  openSocket,
  mediaUrl: (scope, path) => runnerPath(path, scope),
  uploadChunkFallback: 'http',
  hasLeasedPeer: (scope) => Boolean(attempts.get(scope)?.leaseId && availablePeer(scope)),
  syncRunners(runners) {
    supportedRunners.clear()
    for (const runner of runners ?? []) {
      if (runner.workbenchP2p && runner.online && runner.workbenchEnabled !== false) supportedRunners.add(runner.id)
    }
    for (const [scope, attempt] of attempts) {
      if (supportedRunners.has(scope)) continue
      const offline = runners?.find((r) => r.id === scope && !r.online && r.workbenchEnabled !== false)
      if (!attempt.leaseId || !offline?.offlinePeerIds?.includes(attempt.leaseId) || !availablePeer(scope)) stop(scope)
    }
    for (const scope of forwardedSockets.keys()) start(scope)
  },
  trySendOnUploadPeer: (scope, send) => availablePeer(scope)?.tryUpload(send),
  subscribeConnections(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  connectionRevision: () => revision,
  connectionLabel(scope) {
    if (!availablePeer(scope)) return scope ? '转发' : undefined
    const latency = attempts.get(scope)?.latencyMs
    return latency === undefined ? 'P2P' : `P2P · ${latency === 0 ? '<1' : latency} ms`
  },
}
