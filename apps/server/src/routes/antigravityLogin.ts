import type { FastifyInstance, FastifyReply } from 'fastify'
import type { AntigravityNativeLoginSubmitRequest } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { AntigravityNativeLoginError, type AntigravityNativeLoginManager } from '../antigravity/nativeLogin.js'
import { requireAuth } from './guards.js'

const BASE = '/api/agents/antigravity/native-login'

function failure(error: unknown, reply: FastifyReply) {
  if (error instanceof AntigravityNativeLoginError) {
    return reply.code(error.statusCode).send({ error: error.code })
  }
  return reply.code(500).send({ error: 'antigravity_login_failed' })
}

export function registerAntigravityLoginRoutes(
  app: FastifyInstance,
  config: Config,
  manager: AntigravityNativeLoginManager,
): void {
  const auth = { preHandler: requireAuth(config) }
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith(BASE)) reply.header('cache-control', 'no-store')
  })

  app.get(BASE, auth, async (_req, reply) => {
    try {
      return await manager.status()
    } catch (error) {
      return failure(error, reply)
    }
  })

  app.post(`${BASE}/start`, auth, async (_req, reply) => {
    try {
      return await manager.start()
    } catch (error) {
      return failure(error, reply)
    }
  })

  app.post<{ Body: Partial<AntigravityNativeLoginSubmitRequest> }>(`${BASE}/submit`, auth, async (req, reply) => {
    try {
      return await manager.submit(req.body?.loginId, req.body?.code)
    } catch (error) {
      return failure(error, reply)
    }
  })

  app.post<{ Body?: { loginId?: string } }>(`${BASE}/cancel`, auth, async (req, reply) => {
    try {
      manager.cancel(req.body?.loginId)
      return reply.code(204).send()
    } catch (error) {
      return failure(error, reply)
    }
  })

  app.post(`${BASE}/logout`, auth, async (_req, reply) => {
    try {
      return await manager.logout()
    } catch (error) {
      return failure(error, reply)
    }
  })
}
