import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Config } from '../config.js'
import { COOKIE_NAME, verifyMediaTicket, verifySession } from './jwt.js'
import { touchSession } from './sessions.js'

export const WS_BEARER_PROTOCOL_PREFIX = 'aiveos.bearer.'

const DEFAULT_NATIVE_ORIGINS = new Set([
  'capacitor://localhost',
  'https://localhost',
  'http://localhost',
  'app://aiveos',
])

const MEDIA_READ_ROUTE = /^(?:\/r\/[^/]+)?\/api\/(?:images\/[^/?]+|files\/(?:image|download|video))(?:\/|\?|$)/

export function isNativeOrigin(origin: string | undefined): boolean {
  if (!origin || process.env.AIVEOS_ALLOW_NATIVE_ORIGINS === '0') return false
  return DEFAULT_NATIVE_ORIGINS.has(origin.toLowerCase())
}

export function extractBearerToken(req: FastifyRequest): string | undefined {
  const header = req.headers.authorization
  if (typeof header !== 'string') return undefined
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match?.[1]
}

export function extractWsSubprotocolToken(req: FastifyRequest): string | undefined {
  const header = req.headers['sec-websocket-protocol']
  const raw = Array.isArray(header) ? header.join(',') : header
  if (!raw) return undefined
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (trimmed.startsWith(WS_BEARER_PROTOCOL_PREFIX) && trimmed.length > WS_BEARER_PROTOCOL_PREFIX.length) {
      return trimmed.slice(WS_BEARER_PROTOCOL_PREFIX.length)
    }
  }
  return undefined
}

export function extractSessionToken(req: FastifyRequest): string | undefined {
  const cookies = req.cookies as Record<string, string> | undefined
  return extractBearerToken(req) ?? extractWsSubprotocolToken(req) ?? cookies?.[COOKIE_NAME]
}

export function isMediaReadRequest(req: FastifyRequest): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false
  return MEDIA_READ_ROUTE.test(req.url)
}

export function extractMediaTicket(req: FastifyRequest): string | undefined {
  const qIndex = req.url.indexOf('?')
  if (qIndex === -1) return undefined
  const params = new URLSearchParams(req.url.slice(qIndex + 1))
  return params.get('ticket') ?? undefined
}

export function isAuthenticatedRequest(config: Config, req: FastifyRequest): boolean {
  if (config.authDisabled) return true
  const claims = verifySession(config, extractSessionToken(req))
  if (claims) {
    touchSession(config, claims.sid, req.ip)
    return true
  }
  if (isMediaReadRequest(req) && verifyMediaTicket(config, extractMediaTicket(req))) return true
  return false
}

export function stripTicketQuery(urlPath: string): string {
  const qIndex = urlPath.indexOf('?')
  if (qIndex === -1) return urlPath
  const params = new URLSearchParams(urlPath.slice(qIndex + 1))
  if (!params.has('ticket')) return urlPath
  params.delete('ticket')
  const rest = params.toString()
  return rest ? `${urlPath.slice(0, qIndex)}?${rest}` : urlPath.slice(0, qIndex)
}

/**
 * Allows cross-origin Bearer-authenticated requests from native Capacitor/Electron
 * shells without ever enabling `Access-Control-Allow-Credentials`, so browser
 * httpOnly cookies cannot be borrowed cross-origin.
 */
export function registerNativeCors(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin
    if (!isNativeOrigin(origin)) return
    reply.header('Vary', 'Origin')
    reply.header('Access-Control-Allow-Origin', origin)
    reply.header('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS')
    reply.header(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, X-AiveOS-Auth, X-AiveOS-Client, X-AiveOS-Memo-Scope',
    )
    reply.header('Access-Control-Max-Age', '86400')
    if (req.method === 'OPTIONS') {
      return reply.code(204).send()
    }
  })
}
