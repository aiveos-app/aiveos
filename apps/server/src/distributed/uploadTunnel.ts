import crypto from 'node:crypto'
import { WebSocket, type RawData } from 'ws'
import {
  FILE_UPLOAD_CONCURRENCY,
  FILE_UPLOAD_ID,
  packFileUploadChunk,
  unpackFileUploadChunk,
  type FileUploadChunk,
  type FileUploadReceipt,
} from '@aiveos/protocol/file-upload'
import { rawBuffer, TIMEOUT } from './wire.js'
import type { BridgeOptions } from './bridgeTypes.js'

function tunnelError(message: string, statusCode: number) {
  return Object.assign(new Error(message), { statusCode })
}

export class RunnerUploadTunnel {
  readonly #pending = new Map<
    string,
    { resolve: (receipt: FileUploadReceipt) => void; reject: (error: Error) => void; timeout: NodeJS.Timeout }
  >()
  #receiving = 0

  constructor(readonly socket: WebSocket) {
    socket.on('message', (raw, binary) => {
      try {
        if (binary || rawBuffer(raw).length > 16 * 1024) throw new Error('invalid upload receipt')
        const receipt: FileUploadReceipt = JSON.parse(rawBuffer(raw).toString('utf8'))
        if (
          !FILE_UPLOAD_ID.test(receipt.requestId) ||
          !Number.isInteger(receipt.status) ||
          receipt.status < 200 ||
          receipt.status > 599 ||
          !receipt.body ||
          typeof receipt.body !== 'object'
        )
          throw new Error('invalid upload receipt')
        const pending = this.#pending.get(receipt.requestId)
        if (!pending) return
        this.#pending.delete(receipt.requestId)
        clearTimeout(pending.timeout)
        pending.resolve(receipt)
      } catch {
        socket.close(1008, 'invalid upload receipt')
      }
    })
    const dispose = () => {
      for (const pending of this.#pending.values()) {
        clearTimeout(pending.timeout)
        pending.reject(tunnelError('upload_tunnel_disconnected', 503))
      }
      this.#pending.clear()
    }
    socket.on('error', dispose)
    socket.on('close', dispose)
  }

  reserve(): () => void {
    if (this.socket.readyState !== WebSocket.OPEN) throw tunnelError('upload_tunnel_disconnected', 503)
    if (this.#receiving >= FILE_UPLOAD_CONCURRENCY) throw tunnelError('upload_busy', 429)
    this.#receiving += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.#receiving -= 1
    }
  }

  send(uploadId: string, offset: number, bytes: Buffer): Promise<FileUploadReceipt> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(tunnelError('upload_tunnel_disconnected', 503))
    if (this.#pending.size >= FILE_UPLOAD_CONCURRENCY) return Promise.reject(tunnelError('upload_busy', 429))
    const requestId = crypto.randomBytes(16).toString('hex')
    const packet = packFileUploadChunk({ requestId, uploadId, offset, bytes })
    return new Promise((resolve, reject) => {
      const fail = (error: Error) => {
        const pending = this.#pending.get(requestId)
        if (!pending) return
        this.#pending.delete(requestId)
        clearTimeout(pending.timeout)
        reject(error)
      }
      const timeout = setTimeout(() => fail(tunnelError('upload_chunk_timeout', 504)), TIMEOUT)
      this.#pending.set(requestId, { timeout, resolve, reject })
      this.socket.send(packet, { binary: true, compress: false }, (error) => {
        if (error) fail(tunnelError('upload_tunnel_disconnected', 503))
      })
    })
  }
}

export function bindUploadBridge(options: Pick<BridgeOptions, 'localUrl' | 'serviceToken'>, socket: WebSocket): void {
  const pending = new Set<AbortController>()
  socket.on('close', () => {
    for (const controller of pending) controller.abort()
  })
  socket.on('message', (raw, binary) => {
    if (!binary || pending.size >= FILE_UPLOAD_CONCURRENCY) {
      socket.close(1008, 'invalid upload request')
      return
    }
    void writeChunk(raw)
  })

  async function writeChunk(raw: RawData) {
    let chunk: ReturnType<typeof unpackFileUploadChunk>
    try {
      chunk = unpackFileUploadChunk(rawBuffer(raw))
    } catch {
      socket.close(1008, 'invalid upload request')
      return
    }
    const controller = new AbortController()
    pending.add(controller)
    const receipt = await forwardUploadChunk(options, chunk, controller.signal)
    pending.delete(controller)
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(receipt))
  }
}

export async function forwardUploadChunk(
  options: Pick<BridgeOptions, 'localUrl' | 'serviceToken'>,
  chunk: FileUploadChunk,
  signal: AbortSignal,
): Promise<FileUploadReceipt> {
  const deadline = new AbortController()
  const timeout = setTimeout(() => deadline.abort(), TIMEOUT)
  try {
    const response = await fetch(
      new URL('/api/files/uploads/' + chunk.uploadId + '/chunk?offset=' + chunk.offset, options.localUrl),
      {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + options.serviceToken },
        body: Buffer.from(chunk.bytes.buffer as ArrayBuffer, chunk.bytes.byteOffset, chunk.bytes.byteLength),
        signal: AbortSignal.any([signal, deadline.signal]),
        redirect: 'error',
      },
    )
    const body = (await response.json()) as FileUploadReceipt['body']
    return { requestId: chunk.requestId, status: response.status, body }
  } catch {
    return { requestId: chunk.requestId, status: 503, body: { error: 'upload_tunnel_disconnected' } }
  } finally {
    clearTimeout(timeout)
  }
}
