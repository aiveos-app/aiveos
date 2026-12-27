import crypto from 'node:crypto'
import { PeerLeases } from './peerLease.js'
import { HOSTED_CHANNEL, HOSTED_VERSION, connectFramedChannel, type HostedPairing } from '@aiveos/protocol/hosted'
import { type RTCIceCandidateInit, RTCPeerConnection } from 'werift'
import { WebSocket } from 'ws'
import { registerHostedPeerOpener, type HostedPeerChannel } from '../bots/hostedPeerBridge.js'
import { bindWorkbenchPeer, type BridgeOptions } from './bridge.js'
import { parseFrame, type Frame } from './wire.js'

type ConnectionError = 'runner_negotiation_failed' | 'runner_ice_failed' | 'runner_connection_timeout'
type HostedPeer = {
  addCandidate?: (candidate: RTCIceCandidateInit | null) => void
  stop: (error?: ConnectionError) => void
}
type OutboundPeer = {
  targetRunnerId: string
  relay: boolean
  onReady: (iceServers: { urls: string; username?: string; credential?: string }[], trickleIce: boolean) => void
  onAnswer: (sdp: string) => void
  onCandidate: (candidate: RTCIceCandidateInit | null) => void
  stop: (reason?: string) => void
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
  endpoint.searchParams.set('lease', '1')
  const leases = new PeerLeases(60_000, 15_000)
  let socket: WebSocket | undefined
  let retry: NodeJS.Timeout | undefined
  let stopped = false
  let attempts = 0
  const peers = new Map<string, HostedPeer>()
  const outboundPeers = new Map<string, OutboundPeer>()

  const sendSignal = (message: object) => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message))
      return true
    }
    return false
  }

  const openOutboundPeer = (
    targetRunnerId: string,
    callbacks: {
      onOpen: (channel: HostedPeerChannel) => void
      onFrame: (frame: Frame) => void
      onClose: (reason?: string) => void
    },
    relay = false,
  ): (() => void) => {
    let closed = false
    let activePeerId: string | undefined
    let rtc: RTCPeerConnection | undefined
    let transport: ReturnType<typeof connectFramedChannel> | undefined
    let deadline: NodeJS.Timeout | undefined
    let fallbackDispose: (() => void) | undefined

    const finish = (reason?: string, notifySignal = true) => {
      if (closed) return
      closed = true
      clearTimeout(deadline)
      if (activePeerId) {
        outboundPeers.delete(activePeerId)
        if (notifySignal) sendSignal({ type: 'peer.close', peerId: activePeerId })
      }
      transport?.close()
      void rtc?.close().catch(() => {})
      fallbackDispose?.()
      callbacks.onClose(reason)
    }

    const startAttempt = (useRelay: boolean) => {
      const peerId = crypto.randomUUID()
      activePeerId = peerId
      let opened = false
      const candidateQueue: (RTCIceCandidateInit | null)[] = []
      let answerApplied = false

      const retryWithRelay = (reason?: string) => {
        if (closed || opened) return
        clearTimeout(deadline)
        outboundPeers.delete(peerId)
        sendSignal({ type: 'peer.close', peerId })
        transport?.close()
        void rtc?.close().catch(() => {})
        rtc = undefined
        transport = undefined
        if (!useRelay) {
          startAttempt(true)
          return
        }
        finish(reason || 'runner_ice_failed', false)
      }

      deadline = setTimeout(() => retryWithRelay('runner_connection_timeout'), useRelay ? 25_000 : 8_000)
      deadline.unref?.()

      const entry: OutboundPeer = {
        targetRunnerId,
        relay: useRelay,
        onReady: (iceServers, trickleIce) => {
          if (closed || activePeerId !== peerId) return
          const peer = new RTCPeerConnection({
            iceServers,
            iceTransportPolicy: useRelay ? 'relay' : 'all',
            iceUseDefaultStunServer: false,
          })
          rtc = peer
          const channel = peer.createDataChannel(HOSTED_CHANNEL, { ordered: true })
          transport = connectFramedChannel(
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
                  if (typeof data === 'string') finish('invalid_channel_data')
                  else fn(data)
                })
              },
            },
            (rawFrame) => {
              if (closed) return
              try {
                callbacks.onFrame(parseFrame(rawFrame))
              } catch {
                finish('invalid_frame')
              }
            },
            () => {
              if (!opened) retryWithRelay('channel_closed')
              else finish('channel_closed')
            },
          )
          channel.stateChange.subscribe((state) => {
            if (state === 'open' && !opened && !closed && transport) {
              opened = true
              clearTimeout(deadline)
              callbacks.onOpen({
                send: (frame) => transport?.send(frame) ?? false,
                close: () => finish('closed'),
              })
            }
          })
          peer.connectionStateChange.subscribe((state) => {
            if (state === 'failed' || state === 'closed') {
              if (!opened) retryWithRelay('runner_ice_failed')
              else finish('runner_ice_failed')
            }
          })
          if (trickleIce) {
            peer.onIceCandidate.subscribe((candidate) => {
              if (candidate?.candidate && activePeerId === peerId) {
                sendSignal({ type: 'peer.candidate', peerId, candidate: candidate.toJSON() })
              }
            })
            peer.iceGatheringStateChange.subscribe((state) => {
              if (state === 'complete' && activePeerId === peerId) {
                sendSignal({ type: 'peer.candidate', peerId, candidate: null })
              }
            })
          }
          void (async () => {
            const offer = await peer.createOffer()
            await peer.setLocalDescription(offer)
            if (closed || activePeerId !== peerId) return
            const sdp = trickleIce
              ? offer.sdp.replace(/^a=(?:candidate:[^\r\n]*|end-of-candidates)\r?\n/gm, '')
              : (peer.localDescription?.sdp ?? offer.sdp)
            sendSignal({ type: 'peer.offer', peerId, sdp })
          })().catch(() => retryWithRelay('runner_negotiation_failed'))
        },
        onAnswer: (sdp) => {
          if (closed || activePeerId !== peerId || !rtc) return
          void rtc
            .setRemoteDescription({ type: 'answer', sdp })
            .then(() => {
              answerApplied = true
              for (const candidate of candidateQueue.splice(0)) {
                void rtc?.addIceCandidate(candidate).catch(() => {})
              }
            })
            .catch(() => retryWithRelay('runner_negotiation_failed'))
        },
        onCandidate: (candidate) => {
          if (closed || activePeerId !== peerId || !rtc) return
          if (!answerApplied) candidateQueue.push(candidate)
          else void rtc.addIceCandidate(candidate).catch(() => {})
        },
        stop: (reason) => {
          if (!opened && !useRelay && reason && !['runner_offline', 'runner_not_found'].includes(reason)) {
            retryWithRelay(reason)
          } else {
            finish(reason, false)
          }
        },
      }
      outboundPeers.set(peerId, entry)
      if (!sendSignal({ type: 'peer.connect', peerId, targetRunnerId, relay: useRelay })) {
        outboundPeers.delete(peerId)
        finish('signal_offline', false)
      }
    }

    startAttempt(relay)
    return () => finish('aborted')
  }

  registerHostedPeerOpener((targetRunnerId, callbacks) => openOutboundPeer(targetRunnerId, callbacks, false))

  function connect() {
    if (stopped) return
    const signal = new WebSocket(endpoint, {
      headers: { authorization: `Bearer ${options.pairing.runnerId}:${options.pairing.secret}` },
      maxPayload: 128 * 1024,
      handshakeTimeout: 10_000,
    })
    socket = signal
    leases.bind(signal)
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
        } else if (value.type === 'peer.ready' && typeof value.peerId === 'string' && Array.isArray(value.iceServers)) {
          outboundPeers.get(value.peerId)?.onReady(value.iceServers, value.trickleIce === true)
        } else if (value.type === 'peer.answer' && typeof value.peerId === 'string' && typeof value.sdp === 'string') {
          outboundPeers.get(value.peerId)?.onAnswer(value.sdp)
        } else if (value.type === 'peer.candidate' && typeof value.peerId === 'string') {
          outboundPeers.get(value.peerId)?.onCandidate(value.candidate ?? null)
        } else if ((value.type === 'peer.close' || value.type === 'peer.error') && typeof value.peerId === 'string') {
          outboundPeers.get(value.peerId)?.stop(typeof value.error === 'string' ? value.error : undefined)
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
            leases.remove(id)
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
            if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'close', id, error }))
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
          cleanup = bindWorkbenchPeer(
            { ...options, botPeerOnly: value.botPeerOnly === true },
            peer,
            () => {
              clearTimeout(deadline)
              if (!value.relay && value.lease === 1) leases.start(id, stop)
            },
            stop,
          )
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
    signal.on('close', (code) => {
      clearInterval(watchdog)
      for (const [id, peer] of peers) if (code === 1008 || !leases.valid(id)) peer.stop()
      for (const peer of outboundPeers.values()) peer.stop('signal_disconnected')
      outboundPeers.clear()
      options.onStatus?.('disconnected')
      if (!stopped) {
        const baseDelay = Math.min(15_000, 500 * 2 ** Math.min(attempts++, 5))
        const delay = Math.round(baseDelay * (0.7 + Math.random() * 0.6))
        retry = setTimeout(connect, delay)
      }
    })
  }

  connect()
  return () => {
    stopped = true
    registerHostedPeerOpener(undefined)
    clearTimeout(retry)
    socket?.terminate()
    for (const peer of peers.values()) peer.stop()
    for (const peer of outboundPeers.values()) peer.stop('runner_stopped')
    outboundPeers.clear()
  }
}
