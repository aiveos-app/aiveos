import { WebSocket, type RawData } from 'ws'

export const PROTOCOL = 'aiveos-runner-v1'
const MIB = 1024 * 1024
const configuredBodyMiB = Number(process.env.AIVEOS_RUNNER_MAX_BODY_MB?.trim() || '15')
if (!Number.isInteger(configuredBodyMiB) || configuredBodyMiB < 1 || configuredBodyMiB > 100) {
  throw new Error('AIVEOS_RUNNER_MAX_BODY_MB must be an integer from 1 to 100 (MiB)')
}
export const MAX_BODY = configuredBodyMiB * MIB
export const MAX_FRAME = 4 * Math.ceil(MAX_BODY / 3) + MIB
export const MAX_BUFFER = 2 * MAX_FRAME
export const MAX_CHANNELS = 64
export const TIMEOUT = 120_000
export const WORKBENCH_PEER_PATH = '/api/workbench/peer'
export const WORKBENCH_P2P_HEADER = 'x-aiveos-workbench-p2p'
export const WORKBENCH_PEER_BODY_LIMIT = 128 * 1024
const WORKBENCH_SDP_LIMIT = 64 * 1024

export function validWorkbenchOffer(sdp: unknown): sdp is string {
  if (typeof sdp !== 'string' || sdp.length > WORKBENCH_SDP_LIMIT) return false
  const media = sdp.match(/^m=.*$/gm)
  return media?.length === 1 && media[0].startsWith('m=application ')
}

export function requestTimeout(path: string): number {
  const pathname = path.split('?')[0]
  if (pathname === WORKBENCH_PEER_PATH) return 30_000
  // The manager's signed manifest lookup can take up to 100 seconds. Starting
  // an update may additionally require two PM2 calls with 30-second deadlines.
  return pathname === '/api/system/update' || pathname === '/api/system/update/check' ? 180_000 : TIMEOUT
}

export type Frame =
  | { type: 'http'; id: string; method: string; path: string; body?: string; range?: string }
  | { type: 'response'; id: string; status: number; headers: Record<string, string>; body: string }
  | { type: 'open'; id: string; path: string }
  | { type: 'data'; id: string; body: string; binary: boolean }
  | { type: 'close'; id: string }
  | { type: 'failure'; id: string; error: string }
  | { type: 'notify'; id: string; payload: string }

export function isBotPeerPath(value: string, ws = false): boolean {
  if (value.length > 16_384 || /[\\#\r\n\0]/.test(value)) return false
  const pathname = value.split('?')[0]
  if (ws) return pathname === '/ws/bot-peer'
  return /^\/api\/bot-peer\/(?:sessions|approvals|transcript|send|create-session|interrupt|session-detail|git-status|git-diff|models)$/.test(
    pathname,
  )
}

// Only the existing execution API is exposed. No absolute URL, auth, static,
// arbitrary TCP target, redirects, or caller-supplied HTTP headers cross here.
export function allowedPath(value: string, ws = false): boolean {
  if (value.length > 16_384 || /[\\#\r\n\0]/.test(value)) return false
  if (isBotPeerPath(value, ws)) return true
  const pathname = value.split('?')[0]
  if (ws)
    return (
      pathname === '/ws' ||
      pathname === '/ws/terminal' ||
      (/^\/ws\/preview\/\d{4,5}\//.test(pathname) && !/(?:\.\.|%2e|%2f|%5c)/i.test(pathname))
    )
  if (
    /^\/api\/bot-grants(?:\/[a-zA-Z0-9_-]{1,128})?$/.test(pathname) ||
    /^\/api\/bot-sessions(?:\/[a-zA-Z0-9_:-]{1,160})?$/.test(pathname) ||
    pathname === '/api/bot-audit'
  )
    return true
  if (
    /^\/api\/bots(?:\/(?:attention|[a-zA-Z0-9_-]{1,128}(?:\/(?:rotate-token|revoke-token|sessions|attention|chat|chats(?:\/[a-zA-Z0-9_:-]{1,160})?|targets(?:\/[a-zA-Z0-9_-]{1,128})?))?))?$/.test(
      pathname,
    )
  )
    return true
  if (/^\/api\/providers\/(?:codex|claude|antigravity)\/quota$/.test(pathname)) return true
  if (pathname === '/api/agent-profiles/antigravity/key') return true
  if (/^\/api\/memory-source\/(?:locate|import|status|skill)$/.test(pathname)) return true
  if (
    /^\/api\/files\/uploads(?:\/(?:capabilities|check|peer|[a-f0-9]{32}(?:\/(?:complete|chunk-json))?))?$/.test(
      pathname,
    )
  )
    return true
  if (/^\/api\/agents\/(codex|antigravity)\/(network-proxy|restart)$/.test(pathname)) return true
  if (/^\/api\/agents\/(?:codex|antigravity)\/native-login(?:\/(?:start|submit|cancel|logout))?$/.test(pathname))
    return true
  if (
    /^\/api\/(?:codex|claude|opencode|antigravity)\/global(?:\/(?:document|skills|mcp|mcp-document|mcp-status|mcp-login|plugins|hooks))?$/.test(
      pathname,
    )
  )
    return true
  if (
    /^\/api\/git\/(?:status|diff|log|commit-diff|stage|stage-hunk|worktree-target|unstage|discard|commit|fetch|pull|push|branches|checkout|worktrees)$/.test(
      pathname,
    )
  )
    return true
  if (pathname === '/api/preview/ports' || /^\/api\/preview\/\d{4,5}(?:\/.*)?$/.test(pathname))
    return !/%(?:2f|5c|2e)/i.test(pathname) && !pathname.includes('..')
  if (/^\/api\/sessions\/[^/]+\/background-terminals(?:\/[^/]+\/terminate)?$/.test(pathname))
    return !/%(?:2f|5c|2e)/i.test(pathname) && !pathname.includes('..')
  return (
    /^\/api\/(?:health|features|providers(?:\/[^/]+\/models)?|projects|sessions(?:\/[^/]+(?:\/(?:open|fork|fork-turn))?)?|files(?:\/(?:locations|content|diff|find|search|image|download|video))?|images\/[^/]+|agents(?:\/[^/]+\/(?:update|check))?|agent-profiles(?:\/(?:codex|claude|opencode|antigravity)(?:\/(?:profile-[a-f0-9]{16}|native)(?:\/activate|\/models)?|\/models)?)?|system\/update(?:\/check)?)$/.test(
      pathname,
    ) && !/%(?:2f|5c|2e)/i.test(pathname)
  )
}

export function parseFrame(raw: RawData | string): Frame {
  const text = typeof raw === 'string' ? raw : rawBuffer(raw).toString('utf8')
  const frame: unknown = JSON.parse(text)
  if (!frame || typeof frame !== 'object') throw new Error('invalid frame')
  const f = frame as Record<string, unknown>
  if (typeof f.id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(f.id)) throw new Error('invalid id')
  const str = (key: string) => typeof f[key] === 'string'
  switch (f.type) {
    case 'http':
      if (
        !str('path') ||
        !str('method') ||
        !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(f.method as string) ||
        (f.range !== undefined &&
          (typeof f.range !== 'string' || !/^bytes=\d+-\d+$/.test(f.range) || f.range.length > 64)) ||
        (f.body !== undefined && !str('body'))
      )
        break
      return frame as Frame
    case 'open':
      if (str('path')) return frame as Frame
      break
    case 'data':
      if (str('body') && typeof f.binary === 'boolean') return frame as Frame
      break
    case 'close':
      return frame as Frame
    case 'failure':
      if (str('error')) return frame as Frame
      break
    case 'notify':
      if (str('payload') && Buffer.byteLength(f.payload as string, 'utf8') <= 8192) return frame as Frame
      break
    case 'response':
      if (
        Number.isInteger(f.status) &&
        Number(f.status) >= 200 &&
        Number(f.status) <= 599 &&
        str('body') &&
        f.headers &&
        typeof f.headers === 'object' &&
        !Array.isArray(f.headers) &&
        Object.values(f.headers).every((v) => typeof v === 'string')
      )
        return frame as Frame
  }
  throw new Error('invalid frame')
}

function rawByteLength(raw: RawData): number {
  if (Buffer.isBuffer(raw)) return raw.length
  if (Array.isArray(raw)) {
    let total = 0
    for (const chunk of raw) total += chunk.length
    return total
  }
  return raw.byteLength
}

export function sendFrame(socket: WebSocket, frame: Frame): boolean {
  if (socket.readyState !== WebSocket.OPEN) return false
  const data = JSON.stringify(frame)
  const len = Buffer.byteLength(data)
  if (len > MAX_FRAME || socket.bufferedAmount + len > MAX_BUFFER) {
    socket.close(1013, 'runner channel capacity exceeded')
    return false
  }
  socket.send(data)
  return true
}

export function sendData(socket: WebSocket, raw: RawData, binary: boolean): boolean {
  if (socket.readyState !== WebSocket.OPEN) return false
  if (socket.bufferedAmount + rawByteLength(raw) > MAX_BUFFER) {
    socket.close(1013, 'client too slow')
    return false
  }
  socket.send(raw, { binary })
  return true
}

export const RESPONSE_HEADERS = [
  'content-type',
  'cache-control',
  'x-content-type-options',
  'retry-after',
  'location',
  'x-aiveos-preview',
]
export const TRANSFER_HEADERS = ['content-disposition', 'content-length', 'content-range', 'accept-ranges', 'etag']

export function rawBuffer(raw: RawData): Buffer {
  return Array.isArray(raw) ? Buffer.concat(raw) : Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
}
