export const HOSTED_VERSION = 1
export const HOSTED_CHANNEL = 'aiveos-hosted-v1'

const MIB = 1024 * 1024
const envBodyMiB =
  typeof process !== 'undefined' && process?.env?.AIVEOS_RUNNER_MAX_BODY_MB
    ? Number(process.env.AIVEOS_RUNNER_MAX_BODY_MB.trim())
    : Number.NaN
const configuredFrameLimit =
  Number.isInteger(envBodyMiB) && envBodyMiB >= 1 && envBodyMiB <= 100 ? 4 * Math.ceil((envBodyMiB * MIB) / 3) + MIB : 0
export const HOSTED_FRAME_LIMIT = Math.max(32 * MIB, configuredFrameLimit)

export function connectFramedChannel(channel, onFrame, onClose, frameLimit = HOSTED_FRAME_LIMIT) {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const segmentSize = 12 * 1024
  const highWaterMark = 256 * 1024
  const outgoing = []
  let queued = 0
  let position = 0
  let incoming = []
  let received = 0
  let closed = false

  const finish = () => {
    if (closed) return
    closed = true
    outgoing.length = 0
    incoming = []
    onClose()
  }
  const close = () => {
    finish()
    channel.close()
  }

  function flush() {
    if (closed || channel.readyState !== 'open') return
    try {
      while (outgoing.length && channel.bufferedAmount < highWaterMark) {
        const bytes = outgoing[0]
        const end = Math.min(position + segmentSize, bytes.length)
        const final = end === bytes.length
        const segment = new Uint8Array(1 + end - position)
        segment[0] = final ? 1 : 0
        segment.set(bytes.subarray(position, end), 1)
        channel.send(segment.buffer)
        if (final) {
          queued -= bytes.length
          outgoing.shift()
          position = 0
        } else position = end
      }
    } catch {
      close()
    }
  }

  channel.bufferedAmountLowThreshold = highWaterMark / 2
  channel.onOpen(flush)
  channel.onDrain(flush)
  channel.onClose(finish)
  channel.onMessage((message) => {
    if (closed) return
    try {
      const bytes = new Uint8Array(message)
      if (bytes.length < 2 || bytes.length > segmentSize + 1 || bytes[0] > 1) throw new Error('invalid segment')
      received += bytes.length - 1
      if (received > frameLimit) throw new Error('frame too large')
      incoming.push(bytes.subarray(1))
      if (!bytes[0]) return
      const frame = new Uint8Array(received)
      let offset = 0
      for (const data of incoming) {
        frame.set(data, offset)
        offset += data.length
      }
      incoming = []
      received = 0
      onFrame(decoder.decode(frame))
    } catch {
      close()
    }
  })

  return {
    send(frame) {
      if (closed || channel.readyState !== 'open') return false
      const bytes = encoder.encode(JSON.stringify(frame))
      if (bytes.length > frameLimit || queued + bytes.length > 2 * frameLimit) {
        close()
        return false
      }
      queued += bytes.length
      outgoing.push(bytes)
      flush()
      return !closed
    },
    close,
  }
}
