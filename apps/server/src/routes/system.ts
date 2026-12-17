import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { UpdateChannel, UpdateSelection } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { requireAuth } from './guards.js'
import { createUpdateService, UpdateError } from '../system/updateService.js'

/**
 * App update status and trigger.
 *
 * Mounted on the execution service and on the Hub itself. The web client calls
 * the path without a runner prefix on the Hub root and through `/r/<id>/` on a
 * runner, so the URL scope decides which process is updated.
 */
export function registerSystemRoutes(app: FastifyInstance, config: Config, hasActiveTasks?: () => boolean): void {
  const service = createUpdateService(config, { hasActiveTasks })
  let stopBackgroundChecks: (() => void) | undefined
  app.addHook('onReady', async () => {
    stopBackgroundChecks = service.startBackgroundChecks()
  })
  app.addHook('onClose', async () => stopBackgroundChecks?.())
  const auth = { preHandler: requireAuth(config) }

  app.get('/api/system/update', auth, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    const channel = queryChannel(req)
    if (channel === false) return reply.code(400).send({ error: 'update_invalid_channel' })
    return service.status(false, channel)
  })

  app.post('/api/system/update/check', auth, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    if (!sameOrigin(req)) return reply.code(403).send({ error: 'origin_not_allowed' })
    const channel = queryChannel(req)
    if (channel === false) return reply.code(400).send({ error: 'update_invalid_channel' })
    return service.status(true, channel)
  })

  app.post('/api/system/update', auth, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    if (!sameOrigin(req)) return reply.code(403).send({ error: 'origin_not_allowed' })
    const selection = updateSelection(req.body)
    if (selection === false) return reply.code(400).send({ error: 'update_invalid_target' })
    try {
      const job = await service.start(selection)
      return reply.code(202).send({ job })
    } catch (error) {
      if (error instanceof UpdateError) return reply.code(error.status).send({ error: error.code })
      app.log.error({ err: error }, 'app update failed to start')
      return reply.code(500).send({ error: 'update_start_failed' })
    }
  })
}

function queryChannel(req: FastifyRequest): UpdateChannel | undefined | false {
  const channel = (req.query as { channel?: unknown } | undefined)?.channel
  if (channel === undefined) return undefined
  return channel === 'stable' || channel === 'latest' ? channel : false
}

function updateSelection(body: unknown): UpdateSelection | undefined | false {
  if (body === undefined || body === null) return undefined
  if (typeof body !== 'object') return false
  const { channel, commit, tag, requireIdle } = body as Partial<UpdateSelection>
  if (
    (channel !== 'stable' && channel !== 'latest') ||
    typeof commit !== 'string' ||
    !/^[a-f0-9]{12,40}$/.test(commit) ||
    typeof tag !== 'string' ||
    !/^[a-zA-Z0-9._-]+$/.test(tag) ||
    (requireIdle !== undefined && typeof requireIdle !== 'boolean')
  )
    return false
  return { channel, commit, tag, requireIdle }
}

/**
 * A browser always sends `Origin` on a cross-site POST. Requests from the
 * runner bridge carry none, and those are already authenticated by the service
 * token, so an empty Origin is accepted.
 */
function sameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  const allowed = new Set<string>()
  if (req.headers.host) allowed.add(`${req.protocol}://${req.headers.host}`)
  for (const item of (process.env.AIVEOS_PUBLIC_ORIGIN ?? '').split(',')) {
    const trimmed = item.trim()
    if (trimmed) allowed.add(trimmed)
  }
  return allowed.has(origin)
}
