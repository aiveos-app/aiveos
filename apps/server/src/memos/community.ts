import { randomBytes } from 'node:crypto'
import { BlockList, isIP } from 'node:net'
import { Signer } from '@fastify/cookie'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { cookieOptions, verifySession } from '../auth/jwt.js'
import { extractSessionToken } from '../auth/requestAuth.js'
import { touchSession } from '../auth/sessions.js'
import type { Config } from '../config.js'
import { type MemoAccess, MemoStore, registerMemoRoutes } from './routes.js'

const DEVICE_COOKIE = 'aiveos_memo_device'

const local = new BlockList()
local.addSubnet('127.0.0.0', 8)
local.addAddress('::1', 'ipv6')

function isLoopback(ip: string) {
  const family = isIP(ip)
  return family !== 0 && local.check(ip, family === 6 ? 'ipv6' : 'ipv4')
}

/** Forwarded protocol and IP are honored only when Fastify's trusted proxy mode is enabled. */
function memoChannel(req: FastifyRequest): MemoAccess['channel'] {
  if (req.protocol === 'https') return 'secure'
  if (req.protocol !== 'http' || !req.hostname) return 'denied'
  const host = req.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (host === 'localhost' || isLoopback(host)) {
    return isLoopback(req.raw.socket.remoteAddress ?? '') && isLoopback(req.ip) ? 'secure' : 'denied'
  }
  return 'http'
}

export function registerCommunityMemos(app: FastifyInstance, config: Config) {
  const store = new MemoStore(config.stateDir)
  app.addHook('onClose', async () => store.close())

  // A PIN-free browser has no login credential. Give it a separate, vault-only session.
  const signer = new Signer(randomBytes(32))
  const deviceId = (cookie?: string) => {
    const id = cookie && signer.unsign(cookie).value
    return id ? `browser:${id}` : undefined
  }
  if (config.authDisabled) {
    app.addHook('onRequest', async (req, reply) => {
      if (req.method !== 'POST' || !['/api/auth/logout', '/api/auth/logout-all'].includes(req.routeOptions.url ?? ''))
        return
      const id = deviceId(req.cookies[DEVICE_COOKIE])
      if (id) store.revokeSession(id)
      reply.clearCookie(DEVICE_COOKIE, { path: '/' })
    })
  }

  registerMemoRoutes(app, (req, reply) => {
    const access = { store, owner: 'local', channel: memoChannel(req) }
    const claims = verifySession(config, extractSessionToken(req))
    if (claims?.sid) {
      touchSession(config, claims.sid, req.ip)
      return { ...access, session: { id: claims.sid, expiresAt: claims.exp * 1000 } }
    }
    if (!config.authDisabled) return
    let id = deviceId(req.cookies[DEVICE_COOKIE])
    if (!id) {
      const nonce = randomBytes(32).toString('base64url')
      id = `browser:${nonce}`
      reply.setCookie(DEVICE_COOKIE, signer.sign(nonce), cookieOptions(config, config.sessionTtlMs))
    }
    return { ...access, session: { id, expiresAt: Date.now() + config.sessionTtlMs } }
  })
  return (all: boolean, sid?: string) => {
    if (all) store.revokeAll()
    else if (sid) store.revokeSession(sid)
  }
}
