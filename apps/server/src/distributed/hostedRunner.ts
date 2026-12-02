import { HOSTED_CHANNEL, HOSTED_VERSION, connectFramedChannel, type HostedPairing } from '@aiveos/protocol/hosted'
import { RTCPeerConnection } from 'werift'
import { WebSocket } from 'ws'
import { bindExecutionBridge, type BridgeOptions } from './bridge.js'
import { parseFrame } from './wire.js'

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
  let socket: WebSocket | undefined
  let retry: NodeJS.Timeout | undefined
  let stopped = false
  let attempts = 0
  const peers = new Map<string, () => void>()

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
          peers.get(value.id)?.()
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
          const id: string = value.id
          const stop = () => {
            if (!peers.delete(id)) return
            clearTimeout(deadline)
            cleanup?.()
            void peer.close().catch(() => {})
            send({ type: 'close', id })
          }
          const deadline = setTimeout(stop, 35_000)
          deadline.unref()
          peers.set(id, stop)
          peer.connectionStateChange.subscribe((state) => {
            if (state === 'failed' || state === 'closed' || state === 'disconnected') stop()
          })
          let bound = false
          peer.onDataChannel.subscribe((channel) => {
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
                void receive(parseFrame(Buffer.from(frame))).catch(stop)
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
            await peer.setLocalDescription(await peer.createAnswer())
            if (peers.has(id) && peer.localDescription) send({ type: 'answer', id, sdp: peer.localDescription.sdp })
          })().catch(stop)
        }
      } catch {
        signal.close(1008, 'invalid signaling message')
      }
    })
    signal.on('error', () => {})
    signal.on('close', () => {
      clearInterval(watchdog)
      for (const close of peers.values()) close()
      options.onStatus?.('disconnected')
      if (!stopped) retry = setTimeout(connect, Math.min(15_000, 500 * 2 ** Math.min(attempts++, 5)))
    })
  }

  connect()
  return () => {
    stopped = true
    clearTimeout(retry)
    socket?.terminate()
    for (const close of peers.values()) close()
  }
}
