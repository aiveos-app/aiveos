import { WebSocket } from 'ws'
import { HOSTED_CHANNEL, connectFramedChannel } from '@aiveos/protocol/hosted'
import { FILE_UPLOAD_CHANNEL } from '@aiveos/protocol/file-upload'
import type { RTCPeerConnection } from 'werift'
import {
  allowedPath,
  isBotPeerPath,
  MAX_BODY,
  MAX_BUFFER,
  MAX_CHANNELS,
  MAX_FRAME,
  PROTOCOL,
  RESPONSE_HEADERS,
  TRANSFER_HEADERS,
  requestTimeout,
  parseFrame,
  rawBuffer,
  sendData,
  sendFrame,
  WORKBENCH_P2P_HEADER,
  WORKBENCH_PEER_PATH,
  type Frame,
} from './wire.js'
import { isFileTransferPath } from '../files/transfer.js'
import { acceptUploadChannels } from '../files/uploadPeer.js'
import { bindUploadBridge, forwardUploadChunk } from './uploadTunnel.js'
import { WorkbenchPeers } from './workbenchPeers.js'
import type { BridgeOptions } from './bridgeTypes.js'
import { encodeNotifyFramePayload, subscribeRunnerNotify } from '../push/runnerNotifyBus.js'

export type { BridgeOptions }

/** LAN deployments may use plain WS; both transports use the same runner authentication. */
export function parseHubUrl(value: string): URL {
  const hub = new URL(value)
  if (!['ws:', 'wss:'].includes(hub.protocol) || hub.username || hub.password)
    throw new Error('Hub URL must use ws:// or wss:// without embedded credentials')
  return hub
}

/** Reverse connection only: localUrl is operator configuration, never a wire field. */
export function connectRunner(options: BridgeOptions): () => void {
  const local = new URL(options.localUrl)
  if (local.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(local.hostname))
    throw new Error('runner local service must use loopback HTTP')
  const control = connectChannel(options, false)
  const uploads = connectChannel(options, true)
  return () => {
    control()
    uploads()
  }
}

function connectChannel(options: BridgeOptions, uploading: boolean): () => void {
  const hub = parseHubUrl(options.hubUrl)
  hub.pathname = uploading ? '/runner/uploads' : '/runner/connect'
  hub.search = ''
  let stopped = false
  let socket: WebSocket | undefined
  let timer: NodeJS.Timeout | undefined
  let attempts = 0

  const workbenchPeers = uploading
    ? undefined
    : new WorkbenchPeers((peer, onOpen, onClose) => bindWorkbenchPeer(options, peer, onOpen, onClose))
  const connect = () => {
    if (stopped) return
    const channel = new WebSocket(hub, PROTOCOL, {
      ...(options.ca ? { ca: options.ca } : {}),
      rejectUnauthorized: true,
      headers: {
        authorization: `Bearer ${options.token}`,
        'x-runner-id': options.runnerId,
        ...(!uploading ? { [WORKBENCH_P2P_HEADER]: '1', 'x-aiveos-peer-lease': '1' } : {}),
      },
      maxPayload: MAX_FRAME,
      handshakeTimeout: 10_000,
    })
    socket = channel
    if (uploading) bindUploadBridge(options, channel)
    else if (workbenchPeers) {
      workbenchPeers.leases.bind(channel)
      channel.on('close', (code) => {
        if (code === 1008) workbenchPeers.revoke()
        else workbenchPeers.disconnected()
      })
      const send = (frame: Frame) => sendFrame(frame.type === 'close' ? (socket ?? channel) : channel, frame)
      const unsubscribeNotify = subscribeRunnerNotify((payload) => {
        const encoded = encodeNotifyFramePayload(payload)
        send({ type: 'notify', id: encoded.id, payload: encoded.payload })
      })
      channel.on('close', unsubscribeNotify)
      const receive = bindExecutionBridge(
        { ...options, allowUploadPeer: true },
        {
          send,
          onClose: (cleanup) => channel.on('close', cleanup),
        },
      )
      channel.on('message', (raw) => {
        try {
          const frame = parseFrame(raw)
          if (frame.type === 'close' && workbenchPeers.closePeer(frame.id)) return
          const pending =
            frame.type === 'http' && frame.path === WORKBENCH_PEER_PATH
              ? workbenchPeers.answer(frame, send)
              : receive(frame)
          void pending.catch(() => channel.close(1011, 'bridge failure'))
        } catch {
          channel.close(1008, 'invalid hub message')
        }
      })
    }
    // Probe independently: a broken NAT mapping can leave both sockets apparently open.
    let missed = 0
    channel.on('pong', () => {
      missed = 0
    })
    const watchdog = setInterval(() => {
      if (channel.readyState !== WebSocket.OPEN) return
      if (missed >= 2) channel.terminate()
      else {
        missed++
        channel.ping()
      }
    }, 10_000)
    watchdog.unref()
    let opened = false
    channel.on('open', () => {
      opened = true
      attempts = 0
      if (!uploading) options.onStatus?.('connected')
    })
    channel.on('error', (error: Error & { code?: string }) => {
      // Error codes help diagnose certificate failures without logging credentials or URLs.
      if (!uploading) options.onStatus?.(`connection_error:${error.code ?? 'connection_failed'}`)
    })
    channel.on('close', (code) => {
      clearInterval(watchdog)
      if (!uploading) options.onStatus?.(`disconnected:code=${code},missed=${missed}`)
      if (stopped) return
      const delay = opened && code === 1006 ? 100 : Math.min(15_000, 500 * 2 ** Math.min(attempts++, 5))
      timer = setTimeout(connect, delay + Math.random() * 250)
    })
  }
  connect()
  return () => {
    stopped = true
    workbenchPeers?.close()
    clearTimeout(timer)
    socket?.terminate()
  }
}

export function bindWorkbenchPeer(
  options: Pick<BridgeOptions, 'localUrl' | 'serviceToken'> & { botPeerOnly?: boolean },
  peer: RTCPeerConnection,
  onOpen: () => void,
  onClose: () => void,
): () => void {
  let bound = false
  let cleanup: (() => void) | undefined
  const acceptUpload = options.botPeerOnly
    ? undefined
    : acceptUploadChannels((chunk, signal) => forwardUploadChunk(options, chunk, signal))
  peer.onDataChannel.subscribe((channel) => {
    if (channel.label === FILE_UPLOAD_CHANNEL) {
      if (acceptUpload) acceptUpload(channel)
      else channel.close()
      return
    }
    if (bound || channel.label !== HOSTED_CHANNEL || !channel.ordered) {
      channel.close()
      return
    }
    bound = true
    const transport = connectFramedChannel(
      {
        get readyState() {
          return channel.readyState
        },
        get bufferedAmount() {
          return channel.bufferedAmount
        },
        set bufferedAmountLowThreshold(value: number) {
          channel.bufferedAmountLowThreshold = value
        },
        send: (bytes) => channel.send(Buffer.from(bytes)),
        close: () => channel.close(),
        onOpen: (fn) => {
          channel.stateChange.subscribe((state) => {
            if (state === 'open') fn()
          })
        },
        onClose: (fn) => {
          channel.stateChange.subscribe((state) => {
            if (state === 'closed') fn()
          })
        },
        onDrain: (fn) => {
          channel.bufferedAmountLow.subscribe(fn)
        },
        onMessage: (fn) => {
          channel.onMessage.subscribe((data) => {
            if (typeof data === 'string') onClose()
            else fn(data)
          })
        },
      },
      (frame) => {
        void receive(parseFrame(frame)).catch(onClose)
      },
      onClose,
    )
    const receive = bindExecutionBridge(options, {
      send: transport.send,
      onClose: (handler) => {
        cleanup = handler
      },
    })
    channel.stateChange.subscribe((state) => {
      if (state === 'open') onOpen()
    })
    if (channel.readyState === 'open') onOpen()
  })
  return () => cleanup?.()
}

export function bindExecutionBridge(
  options: Pick<BridgeOptions, 'localUrl' | 'serviceToken'> & { allowUploadPeer?: boolean; botPeerOnly?: boolean },
  channel: { send(frame: Frame): boolean; onClose(cleanup: () => void): void },
): (frame: Frame) => Promise<void> {
  const local = new URL(options.localUrl)
  if (local.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(local.hostname))
    throw new Error('runner local service must use loopback HTTP')
  const streams = new Map<string, { socket: WebSocket; queued: { body: Buffer; binary: boolean }[]; bytes: number }>()
  const requests = new Map<string, AbortController>()
  const fail = (id: string, error: string) => channel.send({ type: 'failure', id, error })

  const receive = async (frame: Frame) => {
    if (frame.type === 'http') {
      if (
        (options.botPeerOnly && !isBotPeerPath(frame.path, false)) ||
        !allowedPath(frame.path) ||
        (!options.allowUploadPeer && frame.path.split('?')[0] === '/api/files/uploads/peer')
      ) {
        fail(frame.id, 'path_not_allowed')
        return
      }
      const transfer = isFileTransferPath(frame.path)
      const isPreview = /^\/api\/preview\/\d{4,5}(?:\/|\?|$)/.test(frame.path)
      if ((frame.range && !transfer) || (frame.method === 'HEAD' && !transfer && !isPreview)) {
        fail(frame.id, 'path_not_allowed')
        return
      }
      if (requests.size >= MAX_CHANNELS || requests.has(frame.id)) {
        fail(frame.id, 'runner_busy')
        return
      }
      const body = frame.body ? Buffer.from(frame.body, 'base64') : undefined
      if (body && body.length > MAX_BODY) {
        fail(frame.id, 'request_too_large')
        return
      }
      const controller = new AbortController()
      requests.set(frame.id, controller)
      const timeout = setTimeout(() => controller.abort(), requestTimeout(frame.path))
      try {
        const response = await fetch(new URL(frame.path, local), {
          method: frame.method,
          headers: {
            ...(body ? { 'content-type': 'application/json' } : {}),
            ...(transfer && frame.range ? { range: frame.range } : {}),
            authorization: `Bearer ${options.serviceToken}`,
          },
          body: body && frame.method !== 'GET' && frame.method !== 'HEAD' ? body : undefined,
          signal: controller.signal,
          redirect: isPreview ? 'manual' : 'error',
        })
        const chunks: Buffer[] = []
        let bytes = 0
        if (response.body) {
          const reader = response.body.getReader()
          try {
            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              bytes += value.length
              if (bytes > MAX_BODY) {
                controller.abort()
                throw new Error('response too large')
              }
              chunks.push(Buffer.from(value))
            }
          } finally {
            reader.releaseLock()
          }
        }
        const headers: Record<string, string> = {}
        for (const name of transfer ? [...RESPONSE_HEADERS, ...TRANSFER_HEADERS] : RESPONSE_HEADERS) {
          const value = response.headers.get(name)
          if (value) headers[name] = value
        }
        channel.send({
          type: 'response',
          id: frame.id,
          status: response.status,
          headers,
          body: Buffer.concat(chunks).toString('base64'),
        })
      } catch {
        fail(frame.id, 'runner_request_failed_result_unknown')
      } finally {
        clearTimeout(timeout)
        requests.delete(frame.id)
      }
    } else if (frame.type === 'open') {
      if ((options.botPeerOnly && !isBotPeerPath(frame.path, true)) || !allowedPath(frame.path, true)) {
        fail(frame.id, 'path_not_allowed')
        return
      }
      if (streams.size >= MAX_CHANNELS || streams.has(frame.id)) {
        fail(frame.id, 'runner_busy')
        return
      }
      const target = new URL(frame.path, local)
      target.protocol = 'ws:'
      const ws = new WebSocket(target, {
        headers: { authorization: `Bearer ${options.serviceToken}` },
        maxPayload: MAX_BODY,
        handshakeTimeout: 10_000,
      })
      const stream = { socket: ws, queued: [] as { body: Buffer; binary: boolean }[], bytes: 0 }
      streams.set(frame.id, stream)
      ws.on('open', () => {
        for (const message of stream.queued) sendData(ws, message.body, message.binary)
        stream.queued = []
        stream.bytes = 0
      })
      ws.on('message', (raw, binary) => {
        if (!channel.send({ type: 'data', id: frame.id, body: rawBuffer(raw).toString('base64'), binary })) ws.close()
      })
      const close = () => {
        if (streams.delete(frame.id)) channel.send({ type: 'close', id: frame.id })
      }
      ws.on('close', close)
      ws.on('error', close)
    } else if (frame.type === 'data') {
      const stream = streams.get(frame.id)
      if (!stream) return
      const body = Buffer.from(frame.body, 'base64')
      if (stream.socket.readyState === WebSocket.CONNECTING) {
        stream.bytes += body.length
        if (stream.bytes > MAX_BUFFER) {
          stream.socket.terminate()
          return
        }
        stream.queued.push({ body, binary: frame.binary })
      } else sendData(stream.socket, body, frame.binary)
    } else if (frame.type === 'close') {
      requests.get(frame.id)?.abort()
      const stream = streams.get(frame.id)
      streams.delete(frame.id)
      if (stream?.socket.readyState === WebSocket.CONNECTING) stream.socket.terminate()
      else stream?.socket.close()
    }
  }

  channel.onClose(() => {
    for (const request of requests.values()) request.abort()
    for (const stream of streams.values()) {
      if (stream.socket.readyState === WebSocket.CONNECTING) stream.socket.terminate()
      else stream.socket.close()
    }
    requests.clear()
    streams.clear()
  })
  return receive
}
