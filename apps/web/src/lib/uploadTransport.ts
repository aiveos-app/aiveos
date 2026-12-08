import {
  FILE_UPLOAD_CHANNEL,
  FILE_UPLOAD_CHUNK_BYTES,
  FILE_UPLOAD_CONCURRENCY,
  FILE_UPLOAD_FRAGMENT_BYTES,
  type FileUploadCapabilities,
  type FileUploadReceipt,
  type FileUploadStatus,
  packFileUploadChunk,
} from '@aiveos/protocol'
import { ApiError, getRunnerApi } from './api'
import { workbenchRuntime } from './runtime'

export type UploadLink = 'webrtc' | 'http'
const JSON_CHUNK_BYTES = 512 * 1024
const HANDSHAKE_MS = 16_000
const BUFFER_BYTES = 128 * 1024

function usesJsonChunkFallback(transport = workbenchRuntime().transport) {
  return transport !== undefined && transport.uploadChunkFallback !== 'http'
}

export function newUploadId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function waitForCandidates(peer: RTCPeerConnection, signal: AbortSignal) {
  if (peer.iceGatheringState === 'complete' || signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const finish = () => {
      window.clearTimeout(deadline)
      signal.removeEventListener('abort', finish)
      peer.removeEventListener('icegatheringstatechange', changed)
      resolve()
    }
    const changed = () => {
      if (peer.iceGatheringState === 'complete') finish()
    }
    const deadline = window.setTimeout(finish, 4500)
    signal.addEventListener('abort', finish, { once: true })
    peer.addEventListener('icegatheringstatechange', changed)
  })
}

class UploadChannels {
  readonly lanes: RTCDataChannel[]
  readonly #busy = new Set<RTCDataChannel>()

  constructor(peer: RTCPeerConnection) {
    this.lanes = Array.from({ length: FILE_UPLOAD_CONCURRENCY }, () => {
      const lane = peer.createDataChannel(FILE_UPLOAD_CHANNEL, { ordered: true })
      lane.bufferedAmountLowThreshold = BUFFER_BYTES / 2
      return lane
    })
  }

  trySend(id: string, offset: number, data: Blob, signal: AbortSignal): Promise<FileUploadStatus> | undefined {
    const lane = this.lanes.find((channel) => channel.readyState === 'open' && !this.#busy.has(channel))
    if (!lane) return
    this.#busy.add(lane)
    return this.#send(lane, id, offset, data, signal).finally(() => this.#busy.delete(lane))
  }

  async #send(lane: RTCDataChannel, uploadId: string, offset: number, data: Blob, signal: AbortSignal) {
    const requestId = newUploadId()
    const packet = packFileUploadChunk({ requestId, uploadId, offset, bytes: new Uint8Array(await data.arrayBuffer()) })
    signal.throwIfAborted()
    return new Promise<FileUploadStatus>((resolve, reject) => {
      let cursor = 0
      let settled = false
      const cleanup = () => {
        if (settled) return false
        settled = true
        window.clearTimeout(deadline)
        lane.removeEventListener('message', receive)
        lane.removeEventListener('close', disconnected)
        lane.removeEventListener('error', disconnected)
        lane.removeEventListener('bufferedamountlow', pump)
        signal.removeEventListener('abort', abort)
        return true
      }
      const disconnected = () => {
        if (!cleanup()) return
        lane.close()
        reject(new ApiError('upload_webrtc_disconnected', 503, 'upload_webrtc_disconnected'))
      }
      const abort = () => {
        if (!cleanup()) return
        lane.close()
        reject(signal.reason)
      }
      const receive = (event: MessageEvent) => {
        try {
          if (typeof event.data !== 'string') throw new Error('invalid upload receipt')
          const receipt: FileUploadReceipt = JSON.parse(event.data)
          if (receipt.requestId !== requestId) throw new Error('unexpected upload receipt')
          if (!cleanup()) return
          if ('error' in receipt.body) reject(new ApiError(receipt.body.error, receipt.status, receipt.body.error))
          else resolve(receipt.body)
        } catch {
          disconnected()
        }
      }
      const pump = () => {
        if (settled) return
        if (lane.readyState !== 'open') return disconnected()
        try {
          while (cursor < packet.length && lane.bufferedAmount < BUFFER_BYTES) {
            const end = Math.min(cursor + FILE_UPLOAD_FRAGMENT_BYTES, packet.length)
            const fragment = new Uint8Array(1 + end - cursor)
            fragment[0] = Number(end === packet.length)
            fragment.set(packet.subarray(cursor, end), 1)
            lane.send(fragment.buffer)
            cursor = end
          }
        } catch {
          disconnected()
        }
      }
      const deadline = window.setTimeout(disconnected, 120_000)
      lane.addEventListener('message', receive)
      lane.addEventListener('close', disconnected)
      lane.addEventListener('error', disconnected)
      lane.addEventListener('bufferedamountlow', pump)
      signal.addEventListener('abort', abort, { once: true })
      pump()
    })
  }
}

const managedChannels = new WeakMap<RTCPeerConnection, UploadChannels>()

class UploadPeer {
  readonly #peer = new RTCPeerConnection()
  readonly channels = new UploadChannels(this.#peer)
  readonly #abort = new AbortController()
  readonly #deadline: number

  constructor(runnerId: string, onClosed: () => void) {
    this.#deadline = window.setTimeout(() => this.close(), HANDSHAKE_MS)
    this.#abort.signal.addEventListener('abort', onClosed, { once: true })
    for (const lane of this.channels.lanes) {
      lane.addEventListener('close', () => {
        if (this.channels.lanes.every((channel) => channel.readyState === 'closed')) this.close()
      })
      lane.addEventListener('open', () => window.clearTimeout(this.#deadline), { once: true })
    }
    this.#peer.addEventListener('connectionstatechange', () => {
      if (this.#peer.connectionState === 'failed' || this.#peer.connectionState === 'closed') this.close()
    })
    void this.#connect(runnerId).catch(() => this.close())
  }

  async #connect(runnerId: string) {
    const signal = this.#abort.signal
    await this.#peer.setLocalDescription(await this.#peer.createOffer())
    await waitForCandidates(this.#peer, signal)
    signal.throwIfAborted()
    const local = this.#peer.localDescription
    if (!local) throw new Error('missing upload offer')
    const { sdp } = await getRunnerApi(runnerId).openUploadPeer(local.sdp, signal)
    signal.throwIfAborted()
    await this.#peer.setRemoteDescription({ type: 'answer', sdp })
  }

  close() {
    if (this.#abort.signal.aborted) return
    window.clearTimeout(this.#deadline)
    this.#abort.abort()
    this.#peer.close()
  }
}

export class UploadTransport {
  readonly #api: ReturnType<typeof getRunnerApi>
  #capabilities?: FileUploadCapabilities
  #peer?: UploadPeer
  #retryPeerAt = 0
  #closed = false

  constructor(private readonly runnerId: string) {
    this.#api = getRunnerApi(runnerId)
  }

  async prepare() {
    this.#capabilities ??= await this.#api.uploadCapabilities()
    this.#connectPeer()
  }

  #connectPeer() {
    if (
      this.#closed ||
      usesJsonChunkFallback() ||
      !this.#capabilities?.webRtc ||
      this.#peer ||
      typeof RTCPeerConnection !== 'function' ||
      Date.now() < this.#retryPeerAt
    ) {
      return
    }
    try {
      this.#peer = new UploadPeer(this.runnerId, () => {
        this.#peer = undefined
        this.#retryPeerAt = Date.now() + 15_000
      })
    } catch {
      this.#retryPeerAt = Date.now() + 15_000
    }
  }

  get chunkBytes(): number {
    const bytes = Math.min(this.#capabilities?.chunkBytes || FILE_UPLOAD_CHUNK_BYTES, FILE_UPLOAD_CHUNK_BYTES)
    return usesJsonChunkFallback() ? Math.min(bytes, JSON_CHUNK_BYTES) : bytes
  }

  send(
    id: string,
    offset: number,
    data: Blob,
    signal: AbortSignal,
  ): { link?: UploadLink; result: Promise<FileUploadStatus> } {
    const transport = workbenchRuntime().transport
    const result = transport?.trySendOnUploadPeer?.(this.runnerId, (peer, disconnected) => {
      let channels = managedChannels.get(peer)
      if (!channels) {
        try {
          channels = new UploadChannels(peer)
          managedChannels.set(peer, channels)
        } catch {
          return
        }
      }
      return channels.trySend(id, offset, data, AbortSignal.any([signal, disconnected]))
    })
    if (result) return { link: 'webrtc', result }
    if (usesJsonChunkFallback(transport)) return { result: this.#sendJsonChunk(id, offset, data, signal) }
    this.#connectPeer()
    const direct = this.#peer?.channels.trySend(id, offset, data, signal)
    if (direct) return { link: 'webrtc', result: direct }
    return { link: 'http', result: this.#api.uploadChunk(id, offset, data, signal) }
  }

  async #sendJsonChunk(id: string, offset: number, data: Blob, signal: AbortSignal) {
    const bytes = new Uint8Array(await data.arrayBuffer())
    const chunks: string[] = []
    for (let cursor = 0; cursor < bytes.length; cursor += 8192) {
      chunks.push(String.fromCharCode(...bytes.subarray(cursor, cursor + 8192)))
    }
    signal.throwIfAborted()
    return this.#api.uploadChunkJson(id, offset, btoa(chunks.join('')), signal)
  }

  close() {
    this.#closed = true
    this.#peer?.close()
  }
}
