import crypto from 'node:crypto'
import { WebSocket } from 'ws'
import {
  MAX_BODY,
  MAX_CHANNELS,
  requestTimeout,
  parseFrame,
  rawBuffer,
  sendData,
  sendFrame,
  WORKBENCH_PEER_PATH,
  type Frame,
} from './wire.js'

type Response = Extract<Frame, { type: 'response' }>

export class RunnerOfflineError extends Error {
  statusCode = 503
  constructor() {
    super('runner_offline')
  }
}

export class RunnerTunnel {
  supportsLease = false
  private pending = new Map<
    string,
    { resolve: (value: Response) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >()
  private streams = new Map<string, WebSocket>()
  private internalStreams = new Map<string, { onData: (data: Buffer, binary: boolean) => void; onClose: () => void }>()

  constructor(
    readonly socket: WebSocket,
    readonly workbenchP2p = false,
    private readonly onWorkbenchPeerClose?: (id: string) => void,
    private readonly onNotify?: (payload: string) => void,
  ) {
    socket.on('message', (raw) => {
      try {
        this.receive(parseFrame(raw))
      } catch {
        socket.close(1008, 'invalid runner message')
      }
    })
    socket.on('close', () => this.dispose())
    socket.on('error', () => this.dispose())
  }

  request(method: string, path: string, body?: string, range?: string, signal?: AbortSignal): Promise<Response> {
    const id = crypto.randomUUID()
    if (!signal) return this.sendRequest(id, method, path, body, range)
    signal.throwIfAborted()
    const cancel = () => {
      const pending = this.pending.get(id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(id)
      sendFrame(this.socket, { type: 'close', id })
      pending.reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    return this.sendRequest(id, method, path, body, range).finally(() => signal.removeEventListener('abort', cancel))
  }

  openWorkbenchPeer(id: string, sdp: string, lease = false): Promise<Response> {
    return this.sendRequest(
      id,
      'POST',
      WORKBENCH_PEER_PATH,
      Buffer.from(JSON.stringify({ sdp, lease: lease ? 1 : undefined })).toString('base64'),
    )
  }

  closeWorkbenchPeer(id: string): void {
    const pending = this.pending.get(id)
    if (pending) {
      this.pending.delete(id)
      clearTimeout(pending.timer)
      pending.reject(Object.assign(new Error('workbench_peer_closed'), { statusCode: 410 }))
    }
    sendFrame(this.socket, { type: 'close', id })
  }

  private sendRequest(id: string, method: string, path: string, body?: string, range?: string): Promise<Response> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new RunnerOfflineError())
    if (this.pending.size >= MAX_CHANNELS)
      return Promise.reject(Object.assign(new Error('runner_busy'), { statusCode: 429 }))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        sendFrame(this.socket, { type: 'close', id })
        reject(Object.assign(new Error('runner_timeout_result_unknown'), { statusCode: 504 }))
      }, requestTimeout(path))
      this.pending.set(id, { resolve, reject, timer })
      if (
        !sendFrame(this.socket, {
          type: 'http',
          id,
          method,
          path,
          ...(body ? { body } : {}),
          ...(range ? { range } : {}),
        })
      )
        this.dispose()
    })
  }

  open(client: WebSocket, path: string): void {
    if (this.socket.readyState !== WebSocket.OPEN) {
      client.close(1013, 'runner offline')
      return
    }
    if (this.streams.size + this.internalStreams.size >= MAX_CHANNELS) {
      client.close(1013, 'too many streams')
      return
    }
    const id = crypto.randomUUID()
    this.streams.set(id, client)
    client.on('message', (raw, binary) => {
      if (!sendFrame(this.socket, { type: 'data', id, body: rawBuffer(raw).toString('base64'), binary }))
        client.close(1013, 'runner unavailable')
    })
    const close = () => {
      if (!this.streams.delete(id)) return
      sendFrame(this.socket, { type: 'close', id })
    }
    client.on('close', close)
    client.on('error', close)
    if (!sendFrame(this.socket, { type: 'open', id, path })) client.close(1013, 'runner unavailable')
  }

  openInternal(
    path: string,
    callbacks: { onData: (data: Buffer, binary: boolean) => void; onClose: () => void },
  ): { send: (data: string) => boolean; close: () => void } | undefined {
    if (this.socket.readyState !== WebSocket.OPEN) return undefined
    if (this.streams.size + this.internalStreams.size >= MAX_CHANNELS) return undefined
    const id = crypto.randomUUID()
    this.internalStreams.set(id, callbacks)
    if (!sendFrame(this.socket, { type: 'open', id, path })) {
      this.internalStreams.delete(id)
      return undefined
    }
    return {
      send: (data: string) =>
        this.internalStreams.has(id) &&
        sendFrame(this.socket, { type: 'data', id, body: Buffer.from(data, 'utf8').toString('base64'), binary: false }),
      close: () => {
        if (!this.internalStreams.delete(id)) return
        sendFrame(this.socket, { type: 'close', id })
      },
    }
  }

  private receive(frame: Frame): void {
    if (frame.type === 'notify') {
      this.onNotify?.(frame.payload)
      return
    }
    if (frame.type === 'response' || frame.type === 'failure') {
      const pending = this.pending.get(frame.id)
      if (pending) {
        this.pending.delete(frame.id)
        clearTimeout(pending.timer)
        if (frame.type === 'response') {
          if (Buffer.byteLength(frame.body, 'base64') > MAX_BODY) pending.reject(new Error('runner_response_too_large'))
          else pending.resolve(frame)
        } else pending.reject(Object.assign(new Error(frame.error), { statusCode: 502 }))
      }
    }
    if (frame.type === 'data') {
      const client = this.streams.get(frame.id)
      if (client) sendData(client, Buffer.from(frame.body, 'base64'), frame.binary)
      const internal = this.internalStreams.get(frame.id)
      if (internal) internal.onData(Buffer.from(frame.body, 'base64'), frame.binary)
    } else if (frame.type === 'close' || frame.type === 'failure') {
      if (frame.type === 'close') this.onWorkbenchPeerClose?.(frame.id)
      const client = this.streams.get(frame.id)
      this.streams.delete(frame.id)
      client?.close(1012, 'runner stream closed; reconnect to restore state')
      const internal = this.internalStreams.get(frame.id)
      this.internalStreams.delete(frame.id)
      internal?.onClose()
    }
  }

  private dispose(): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new RunnerOfflineError())
    }
    this.pending.clear()
    for (const client of this.streams.values()) client.close(1012, 'runner disconnected')
    this.streams.clear()
    for (const internal of this.internalStreams.values()) internal.onClose()
    this.internalStreams.clear()
  }
}
