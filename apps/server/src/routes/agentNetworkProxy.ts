import type { AgentNetworkProxyId, AgentNetworkProxyStatus } from '@aiveos/protocol'
import type { FastifyInstance } from 'fastify'
import { AgentNetworkProxyError, isNetworkProxyAgent, type AgentNetworkProxyStore } from '../agents/networkProxy.js'
import type { Config } from '../config.js'
import { requireAuth } from './guards.js'

export function registerAgentNetworkProxyRoutes(
  app: FastifyInstance,
  config: Config,
  store: AgentNetworkProxyStore,
  availability: (agent: AgentNetworkProxyId) => Pick<AgentNetworkProxyStatus, 'managed' | 'available'>,
  restart: (agent: AgentNetworkProxyId) => Promise<void>,
) {
  const auth = { preHandler: requireAuth(config) }
  app.get<{ Params: { id: string } }>('/api/agents/:id/network-proxy', auth, async (req, reply) => {
    const { id } = req.params
    reply.header('cache-control', 'no-store')
    if (!isNetworkProxyAgent(id)) return reply.code(404).send({ error: 'unknown_agent' })
    return store.status(id, availability(id))
  })
  app.put<{ Params: { id: string } }>('/api/agents/:id/network-proxy', auth, async (req, reply) => {
    const { id } = req.params
    reply.header('cache-control', 'no-store')
    if (!isNetworkProxyAgent(id)) return reply.code(404).send({ error: 'unknown_agent' })
    const state = availability(id)
    if (!state.managed) return reply.code(409).send({ error: 'agent_external' })
    try {
      store.save(id, req.body)
      return store.status(id, state)
    } catch (error) {
      if (error instanceof AgentNetworkProxyError) return reply.code(error.statusCode).send({ error: error.message })
      throw error
    }
  })
  app.post<{ Params: { id: string } }>('/api/agents/:id/restart', auth, async (req, reply) => {
    const { id } = req.params
    reply.header('cache-control', 'no-store')
    if (!isNetworkProxyAgent(id)) return reply.code(404).send({ error: 'unknown_agent' })
    const state = availability(id)
    if (!state.managed) return reply.code(409).send({ error: 'agent_external' })
    if (!state.available) return reply.code(409).send({ error: 'agent_unavailable' })
    try {
      await store.restart(id, () => restart(id))
      return store.status(id, state)
    } catch (error) {
      if (error instanceof AgentNetworkProxyError) return reply.code(error.statusCode).send({ error: error.message })
      throw error
    }
  })
}
