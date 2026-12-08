import type { RTCDataChannel, RTCPeerConnection } from 'werift'
import {
  FILE_UPLOAD_CHANNEL,
  FILE_UPLOAD_CONCURRENCY,
  FILE_UPLOAD_FRAGMENT_BYTES,
  FILE_UPLOAD_PACKET_BYTES,
  type FileUploadChunk,
  type FileUploadReceipt,
  unpackFileUploadChunk,
} from '@aiveos/protocol/file-upload'
import { type FileUploadStore, uploadFailure } from './uploads.js'
import { WorkspaceError } from './workspace.js'

const HANDSHAKE_MS = 30_000
const IDLE_MS = 90_000
const MAX_PEERS = 8
let implementation: Promise<typeof import('werift') | null> | undefined

export function loadWebRtc() {
  implementation ??= import('werift').catch(() => null)
  return implementation
}

export class UploadPeers {
  readonly #disposers = new Set<() => void>()

  constructor(private readonly store: FileUploadStore) {}

  async available(): Promise<boolean> {
    return (await loadWebRtc()) !== null
  }

  async answer(sdp: unknown): Promise<string> {
    if (typeof sdp !== 'string' || sdp.length === 0 || sdp.length > 64 * 1024 || !/^m=application /m.test(sdp))
      throw new WorkspaceError('invalid upload offer', 400, 'upload_bad_offer')
    const rtc = await loadWebRtc()
    if (!rtc) throw new WorkspaceError('WebRTC unavailable', 503, 'upload_webrtc_unavailable')
    if (this.#disposers.size >= MAX_PEERS) throw new WorkspaceError('upload peers busy', 429, 'upload_busy')
    const peer = new rtc.RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false })
    let deadline: NodeJS.Timeout | undefined
    const dispose = () => {
      if (!this.#disposers.delete(dispose)) return
      clearTimeout(deadline)
      void peer.close().catch(() => undefined)
    }
    const touch = (timeout = IDLE_MS) => {
      clearTimeout(deadline)
      deadline = setTimeout(dispose, timeout)
      deadline.unref()
    }
    this.#disposers.add(dispose)
    touch(HANDSHAKE_MS)
    this.#bind(peer, touch, dispose)
    try {
      await peer.setRemoteDescription({ type: 'offer', sdp })
      await peer.setLocalDescription(await peer.createAnswer())
      const answer = peer.localDescription?.sdp
      if (!answer || !this.#disposers.has(dispose)) throw new Error('missing upload answer')
      return answer
    } catch {
      dispose()
      throw new WorkspaceError('upload WebRTC negotiation failed', 502, 'upload_webrtc_failed')
    }
  }

  #bind(peer: RTCPeerConnection, touch: () => void, dispose: () => void): void {
    peer.connectionStateChange.subscribe((state) => {
      if (state === 'failed' || state === 'closed') dispose()
    })
    peer.onDataChannel.subscribe(
      acceptUploadChannels(async ({ requestId, uploadId, offset, bytes }) => {
        try {
          const body = await this.store.append(uploadId, offset, bytes)
          return { requestId, status: 200, body }
        } catch (error) {
          return { requestId, ...uploadFailure(error) }
        }
      }, touch),
    )
  }

  close(): void {
    for (const dispose of this.#disposers) dispose()
  }
}

export function acceptUploadChannels(
  write: (chunk: FileUploadChunk, signal: AbortSignal) => Promise<FileUploadReceipt>,
  touch: () => void = () => {},
): (channel: RTCDataChannel) => void {
  const channels = new Set<RTCDataChannel>()
  return (channel) => {
    if (channel.label !== FILE_UPLOAD_CHANNEL || !channel.ordered || channels.size >= FILE_UPLOAD_CONCURRENCY) {
      channel.close()
      return
    }
    const controller = new AbortController()
    let fragments: Buffer[] = []
    let received = 0
    let writing = false
    channels.add(channel)
    channel.stateChange.subscribe((state) => {
      if (state === 'open') touch()
      else if (state === 'closed') {
        channels.delete(channel)
        fragments = []
        controller.abort()
      }
    })
    channel.onMessage.subscribe((data) => {
      touch()
      if (
        writing ||
        typeof data === 'string' ||
        data.length < 2 ||
        data.length > FILE_UPLOAD_FRAGMENT_BYTES + 1 ||
        data[0] > 1 ||
        (data[0] === 0 && data.length !== FILE_UPLOAD_FRAGMENT_BYTES + 1) ||
        received + data.length - 1 > FILE_UPLOAD_PACKET_BYTES
      ) {
        fragments = []
        channel.close()
        return
      }
      fragments.push(data.subarray(1))
      received += data.length - 1
      if (data[0] === 0) return
      const packet = Buffer.concat(fragments, received)
      fragments = []
      received = 0
      writing = true
      void append(packet)
    })

    async function append(packet: Buffer) {
      try {
        const receipt = await write(unpackFileUploadChunk(packet), controller.signal)
        if (channel.readyState === 'open') channel.send(JSON.stringify(receipt))
      } catch {
        channel.close()
      } finally {
        writing = false
      }
    }
  }
}
