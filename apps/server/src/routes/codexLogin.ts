import type { FastifyInstance, FastifyReply } from 'fastify'
import type { CodexNativeLoginStartRequest, CodexNativeLoginSubmitRequest } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { CodexNativeLoginError, type CodexNativeLoginManager } from '../agents/providerFacades.js'
import { requireAuth } from './guards.js'

const BASE = '/api/agents/codex/native-login'

function failure(error: unknown, reply: FastifyReply) {
  if (error instanceof CodexNativeLoginError) {
    return reply.code(error.statusCode).send({ error: error.code })
  }
  return reply.code(500).send({ error: 'codex_login_failed' })
}

export function registerCodexLoginRoutes(app: FastifyInstance, config: Config, manager: CodexNativeLoginManager): void {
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

  app.post<{ Body?: Partial<CodexNativeLoginStartRequest> }>(`${BASE}/start`, auth, async (req, reply) => {
    try {
      return await manager.start(req.body?.mode)
    } catch (error) {
      return failure(error, reply)
    }
  })

  app.post<{ Body: Partial<CodexNativeLoginSubmitRequest> }>(`${BASE}/submit`, auth, async (req, reply) => {
    try {
      return await manager.submit(req.body?.loginId, req.body?.callbackUrl)
    } catch (error) {
      return failure(error, reply)
    }
  })

  app.post<{ Body?: { loginId?: string } }>(`${BASE}/cancel`, auth, async (req, reply) => {
    try {
      await manager.cancel(req.body?.loginId)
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
