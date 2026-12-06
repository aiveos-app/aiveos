import { HOSTED_CHANNEL, HOSTED_VERSION, connectFramedChannel, type HostedPairing } from '@aiveos/protocol/hosted'
import { FILE_UPLOAD_CHANNEL } from '@aiveos/protocol/file-upload'
import { type RTCIceCandidateInit, RTCPeerConnection } from 'werift'
import { WebSocket } from 'ws'
import { acceptUploadChannels } from '../files/uploadPeer.js'
import { bindExecutionBridge, type BridgeOptions } from './bridge.js'
import { forwardUploadChunk } from './uploadTunnel.js'
import { parseFrame } from './wire.js'

type ConnectionError = 'runner_negotiation_failed' | 'runner_ice_failed' | 'runner_connection_timeout'
type HostedPeer = {
  addCandidate?: (candidate: RTCIceCandidateInit | null) => void
  stop: (error?: ConnectionError) => void
}

export function parseHostedPairing(raw: string): HostedPairing {
  const record: HostedPairing = JSON.parse(raw)
  const endpoint = new URL(record.endpoint)
  const local = endpoint.hostname === '127.0.0.1' || endpoint.hostname === 'localhost'
  if (
    (endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:')) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.pathname !== '/' ||
    endpoint.search ||
    endpoint.hash ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(record.runnerId) ||
    !/^[a-f0-9]{64}$/.test(record.secret)
  )
    throw new Error('Invalid hosted Runner configuration')
  return record
}

export function connectHostedRunner(
  options: Pick<BridgeOptions, 'localUrl' | 'serviceToken' | 'onStatus'> & { pairing: HostedPairing },
): () => void {
  const endpoint = new URL('/api/hosted/runner', options.pairing.endpoint)
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
  endpoint.searchParams.set('trickle', 'true')
  let socket: WebSocket | undefined
  let retry: NodeJS.Timeout | undefined
  let stopped = false
  let attempts = 0
  const peers = new Map<string, HostedPeer>()

  function connect() {
    if (stopped) return
    const signal = new WebSocket(endpoint, {
      headers: { authorization: `Bearer ${options.pairing.runnerId}:${options.pairing.secret}` },
      maxPayload: 128 * 1024,
      handshakeTimeout: 10_000,
    })
    socket = signal
    let lastPing = Date.now()
    const watchdog = setInterval(() => {
      if (Date.now() - lastPing > 70_000) signal.terminate()
    }, 15_000)
    watchdog.unref()
    signal.on('ping', () => {
      lastPing = Date.now()
    })
    const send = (message: object) => {
      if (signal.readyState === WebSocket.OPEN) signal.send(JSON.stringify(message))
    }

    signal.on('message', (raw) => {
      try {
        const value = JSON.parse(raw.toString())
        if (value.type === 'registered' && value.version === HOSTED_VERSION) {
          attempts = 0
          options.onStatus?.('connected')
        } else if (value.type === 'close' && typeof value.id === 'string') {
          peers.get(value.id)?.stop()
        } else if (
          value.type === 'candidate' &&
          typeof value.id === 'string' &&
          (value.candidate === null || typeof value.candidate?.candidate === 'string')
        ) {
          peers.get(value.id)?.addCandidate?.(value.candidate)
        } else if (
          value.type === 'offer' &&
          typeof value.id === 'string' &&
          typeof value.sdp === 'string' &&
          typeof value.relay === 'boolean' &&
          Array.isArray(value.iceServers)
        ) {
          if (peers.has(value.id) || peers.size >= 16) return
          const iceServers = value.iceServers.filter(
            (entry: { urls?: unknown }) =>
              typeof entry.urls === 'string' && (value.relay ? /^turns?:/.test(entry.urls) : /^stun:/.test(entry.urls)),
          )
          const peer = new RTCPeerConnection({
            iceServers,
            iceTransportPolicy: value.relay ? 'relay' : 'all',
            iceUseDefaultStunServer: false,
          })
          let cleanup: (() => void) | undefined
          let disconnectedTimer: NodeJS.Timeout | undefined
          const id: string = value.id
          let hasRemoteMdns = /\.local\.?\s+\d+/i.test(value.sdp)
          const stop = (error?: ConnectionError) => {
            if (peers.get(id) !== session) return
            peers.delete(id)
            clearTimeout(deadline)
            clearTimeout(disconnectedTimer)
            if (error) {
              console.warn('Hosted Runner WebRTC connection failed', {
                error,
                relay: value.relay,
                iceState: peer.iceConnectionState,
                hasRemoteMdns,
              })
            }
            cleanup?.()
            void peer.close().catch(() => {})
            send({ type: 'close', id, error })
          }
          const deadline = setTimeout(() => stop('runner_connection_timeout'), 35_000)
          deadline.unref()
          const session: HostedPeer = { stop }
          const trickleIce = value.trickleIce === true
          const candidateQueue: (RTCIceCandidateInit | null)[] = []
          let answerSent = false
          if (trickleIce) {
            const sendCandidate = (candidate: RTCIceCandidateInit | null) => {
              if (peers.get(id) !== session) return
              if (answerSent) send({ type: 'candidate', id, candidate })
              else candidateQueue.push(candidate)
            }
            peer.onIceCandidate.subscribe((candidate) => {
              if (candidate?.candidate) sendCandidate(candidate.toJSON())
            })
            peer.iceGatheringStateChange.subscribe((state) => {
              if (state === 'complete') sendCandidate(null)
            })
            session.addCandidate = (candidate) => {
              hasRemoteMdns ||= /\.local\.?\s+\d+/i.test(candidate?.candidate ?? '')
              void peer.addIceCandidate(candidate).catch(() => stop('runner_negotiation_failed'))
            }
          }
          peers.set(id, session)
          peer.connectionStateChange.subscribe((state) => {
            if (state === 'disconnected') {
              disconnectedTimer ??= setTimeout(() => stop('runner_ice_failed'), 5000).unref()
              return
            }
            clearTimeout(disconnectedTimer)
            disconnectedTimer = undefined
            if (state === 'failed') {
              stop(peer.iceConnectionState === 'failed' ? 'runner_ice_failed' : 'runner_negotiation_failed')
            }
            if (state === 'closed') stop()
          })
          let bound = false
          const acceptUpload = acceptUploadChannels((chunk, signal) => forwardUploadChunk(options, chunk, signal))
          peer.onDataChannel.subscribe((channel) => {
            if (channel.label === FILE_UPLOAD_CHANNEL) {
              acceptUpload(channel)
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
                    if (typeof data === 'string') stop()
                    else fn(data)
                  })
                },
              },
              (frame) => {
                void receive(parseFrame(Buffer.from(frame))).catch(() => stop())
              },
              stop,
            )
            channel.stateChange.subscribe((state) => {
              if (state === 'open') clearTimeout(deadline)
            })
            if (channel.readyState === 'open') clearTimeout(deadline)
            const receive = bindExecutionBridge(options, {
              send: transport.send,
              onClose: (handler) => {
                cleanup = handler
              },
            })
          })
          void (async () => {
            await peer.setRemoteDescription({ type: 'offer', sdp: value.sdp })
            const answer = await peer.createAnswer()
            if (peers.get(id) !== session) return
            if (trickleIce) {
              // Trickle candidates separately so the browser receives each one once.
              const sdp = answer.sdp.replace(/^a=(?:candidate:[^\r\n]*|end-of-candidates)\r?\n/gm, '')
              send({ type: 'answer', id, sdp })
              answerSent = true
              for (const candidate of candidateQueue.splice(0)) send({ type: 'candidate', id, candidate })
            }
            await peer.setLocalDescription(answer)
            if (!trickleIce && peers.get(id) === session && peer.localDescription)
              send({ type: 'answer', id, sdp: peer.localDescription.sdp })
          })().catch(() => stop('runner_negotiation_failed'))
        }
      } catch {
        signal.close(1008, 'invalid signaling message')
      }
    })
    signal.on('error', () => {})
    signal.on('close', () => {
      clearInterval(watchdog)
      for (const peer of peers.values()) peer.stop()
      options.onStatus?.('disconnected')
      if (!stopped) retry = setTimeout(connect, Math.min(15_000, 500 * 2 ** Math.min(attempts++, 5)))
    })
  }

  connect()
  return () => {
    stopped = true
    clearTimeout(retry)
    socket?.terminate()
    for (const peer of peers.values()) peer.stop()
  }
}
