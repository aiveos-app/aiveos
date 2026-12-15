import { PeerLeases } from './peerLease.js'
import type { RTCPeerConnection } from 'werift'
import { loadWebRtc } from '../files/uploadPeer.js'
import { validWorkbenchOffer, WORKBENCH_PEER_BODY_LIMIT, type Frame } from './wire.js'

const MAX_PEERS = 16
const HANDSHAKE_MS = 30_000

type AttachPeer = (peer: RTCPeerConnection, onOpen: () => void, onClose: () => void) => () => void

export class WorkbenchPeers {
  private readonly peers = new Map<string, () => void>()
  private closed = false
  readonly leases = new PeerLeases(300_000, 30_000)

  constructor(private readonly attachPeer: AttachPeer) {}

  async answer(frame: Extract<Frame, { type: 'http' }>, send: (frame: Frame) => boolean): Promise<void> {
    const respond = (status: number, body: object) =>
      send({
        type: 'response',
        id: frame.id,
        status,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(body)).toString('base64'),
      })
    let offer: unknown
    let leased = false
    if (frame.method === 'POST' && frame.body && Buffer.byteLength(frame.body, 'base64') <= WORKBENCH_PEER_BODY_LIMIT) {
      try {
        const body = JSON.parse(Buffer.from(frame.body, 'base64').toString())
        offer = body?.sdp
        leased = body?.lease === 1
      } catch {
        // An invalid offer receives a response without affecting the runner tunnel.
      }
    }
    if (!validWorkbenchOffer(offer)) {
      respond(400, { error: 'workbench_bad_offer' })
      return
    }
    if (this.closed || this.peers.has(frame.id) || this.peers.size >= MAX_PEERS) {
      respond(429, { error: 'workbench_peer_busy' })
      return
    }
    let peer: RTCPeerConnection | undefined
    let cleanup: (() => void) | undefined
    let disconnected: NodeJS.Timeout | undefined
    let answered = false
    const close = () => {
      if (this.peers.get(frame.id) !== close) return
      this.peers.delete(frame.id)
      this.leases.remove(frame.id)
      clearTimeout(deadline)
      clearTimeout(disconnected)
      cleanup?.()
      void peer?.close().catch(() => undefined)
      if (answered) send({ type: 'close', id: frame.id })
    }
    this.peers.set(frame.id, close)
    const deadline = setTimeout(close, HANDSHAKE_MS)
    deadline.unref()
    try {
      const rtc = await loadWebRtc()
      if (this.peers.get(frame.id) !== close) return
      if (!rtc) {
        close()
        respond(503, { error: 'workbench_webrtc_unavailable' })
        return
      }
      peer = new rtc.RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false })
      cleanup = this.attachPeer(
        peer,
        () => {
          clearTimeout(deadline)
          if (leased) this.leases.start(frame.id, close)
        },
        close,
      )
      peer.connectionStateChange.subscribe((state) => {
        if (state === 'disconnected') {
          disconnected ??= setTimeout(close, 5000).unref()
          return
        }
        clearTimeout(disconnected)
        disconnected = undefined
        if (state === 'failed' || state === 'closed') close()
      })
      await peer.setRemoteDescription({ type: 'offer', sdp: offer })
      const answer = await peer.createAnswer()
      if (this.peers.get(frame.id) !== close) return
      await peer.setLocalDescription(answer)
      if (this.peers.get(frame.id) !== close) return
      const sdp = peer.localDescription?.sdp
      if (!sdp) throw new Error('missing workbench answer')
      answered = respond(201, { sdp })
      if (!answered) close()
    } catch {
      if (this.peers.get(frame.id) !== close) return
      close()
      respond(502, { error: 'workbench_webrtc_failed' })
    }
  }

  closePeer(id: string): boolean {
    const close = this.peers.get(id)
    close?.()
    return close !== undefined
  }

  disconnected() {
    for (const [id, close] of this.peers) if (!this.leases.valid(id)) close()
  }

  revoke() {
    for (const close of this.peers.values()) close()
  }

  close(): void {
    this.closed = true
    this.revoke()
  }
}
