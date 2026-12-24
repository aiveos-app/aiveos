import crypto from 'node:crypto'
import jwt from 'jsonwebtoken'
import type { AuthSessionVia } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { isSessionRevoked } from './sessions.js'

export interface SessionClaims {
  sub: 'owner'
  /**
   * Session generation. Bumping `config.sessionVersion` invalidates every
   * token issued before it (login, PIN change, "log out all devices").
   */
  ver: number
  /** Per-device session identifier used for individual device revocation. */
  sid?: string
  /** Authentication provenance; `'qr'` sessions are restricted from pairing or approving other devices. */
  via?: AuthSessionVia
  iat: number
  exp: number
}

export interface MediaTicketClaims {
  sub: 'media'
  ver: number
  iat: number
  exp: number
}

export const COOKIE_NAME = 'aiveos_session'
export const MEDIA_TICKET_TTL_MS = 5 * 60 * 1000

export function signSession(
  config: Config,
  options: { sid?: string; via?: AuthSessionVia } = {},
): { token: string; expiresAt: number; sid: string; via: AuthSessionVia } {
  const sid = options.sid ?? crypto.randomBytes(12).toString('base64url')
  const via: AuthSessionVia = options.via ?? 'pin'
  const expiresAt = Date.now() + config.sessionTtlMs
  const token = jwt.sign({ sub: 'owner', ver: config.sessionVersion, sid, via }, config.secret, {
    algorithm: 'HS256',
    expiresIn: Math.floor(config.sessionTtlMs / 1000),
  })
  return { token, expiresAt, sid, via }
}

export function verifySession(config: Config, token: string | undefined): SessionClaims | null {
  if (!token) return null
  try {
    const claims = jwt.verify(token, config.secret, { algorithms: ['HS256'] }) as SessionClaims
    // A token from before the last bump has a stale `ver` and must not be
    // treated as authenticated even though its signature still verifies.
    if (claims.sub !== 'owner' || claims.ver !== config.sessionVersion) return null
    if (claims.sid && isSessionRevoked(config, claims.sid)) return null
    return claims
  } catch {
    return null
  }
}

export function signMediaTicket(config: Config): { ticket: string; expiresAt: number } {
  const expiresAt = Date.now() + MEDIA_TICKET_TTL_MS
  const ticket = jwt.sign({ sub: 'media', ver: config.sessionVersion }, config.secret, {
    algorithm: 'HS256',
    expiresIn: Math.floor(MEDIA_TICKET_TTL_MS / 1000),
  })
  return { ticket, expiresAt }
}

export function verifyMediaTicket(config: Config, ticket: string | undefined): MediaTicketClaims | null {
  if (!ticket) return null
  try {
    const claims = jwt.verify(ticket, config.secret, { algorithms: ['HS256'] }) as MediaTicketClaims
    return claims.sub === 'media' && claims.ver === config.sessionVersion ? claims : null
  } catch {
    return null
  }
}

export function cookieOptions(config: Config, maxAgeMs: number) {
  return {
    httpOnly: true,
    // Lax (not Strict) so the cookie still rides along on a top-level
    // navigation to the app. The app is same-origin behind one port.
    sameSite: 'lax' as const,
    // No TLS on a LAN deployment; `secure` would silently break login there.
    // Set AIVEOS_SECURE_COOKIE=1 when terminating TLS in front.
    secure: process.env.AIVEOS_SECURE_COOKIE === '1',
    path: '/',
    maxAge: Math.floor(maxAgeMs / 1000),
  }
}
