import type { FastifyInstance, FastifyReply } from 'fastify'
import type { CodexHooksChange, CodexMcpChange, CodexPluginChange } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { CodexGlobalStore, codexGlobalFailure } from '../agents/codexGlobal.js'
import type { CodexExtensions } from '../codex/extensions.js'
import { requireAuth } from './guards.js'

export function registerCodexGlobalRoutes(
  app: FastifyInstance,
  config: Config,
  store = new CodexGlobalStore(),
  extensions?: CodexExtensions,
): void {
  const auth = { preHandler: requireAuth(config) }
  app.addHook('onSend', async (request, reply) => {
    if (request.url.startsWith('/api/codex/global')) reply.header('Cache-Control', 'no-store')
  })
  app.get('/api/codex/global', auth, async (_req, reply) => {
    try {
      return await store.catalog()
    } catch (error) {
      const failure = codexGlobalFailure(error)
      return reply.code(failure.status).send({ error: failure.code })
    }
  })
  app.get<{ Querystring: { id?: string } }>('/api/codex/global/document', auth, async (req, reply) => {
    try {
      return store.read(req.query.id ?? '')
    } catch (error) {
      const failure = codexGlobalFailure(error)
      return reply.code(failure.status).send({ error: failure.code })
    }
  })
  app.put<{ Body: { id?: string; text?: string; revision?: string } }>(
    '/api/codex/global/document',
    {
      ...auth,
      bodyLimit: 4 * 1024 * 1024,
    },
    async (req, reply) => {
      try {
        return store.save(req.body?.id ?? '', req.body?.text as string, req.body?.revision ?? '')
      } catch (error) {
        const failure = codexGlobalFailure(error)
        return reply.code(failure.status).send({ error: failure.code })
      }
    },
  )
  app.post<{ Body: { name?: string; text?: string } }>(
    '/api/codex/global/skills',
    {
      ...auth,
      bodyLimit: 4 * 1024 * 1024,
    },
    async (req, reply) => {
      try {
        return reply.code(201).send(store.createSkill(req.body?.name ?? '', req.body?.text as string))
      } catch (error) {
        const failure = codexGlobalFailure(error)
        return reply.code(failure.status).send({ error: failure.code })
      }
    },
  )
  if (!extensions) return

  async function respond(reply: FastifyReply, action: () => Promise<unknown>) {
    try {
      return await action()
    } catch (error) {
      const { status, code } = codexGlobalFailure(error)
      return reply.code(status).send({ error: code })
    }
  }

  const edit = { ...auth, bodyLimit: 1024 * 1024 }
  app.get('/api/codex/global/mcp', auth, (_req, reply) => respond(reply, () => extensions.mcp()))
  app.put<{ Body: CodexMcpChange }>('/api/codex/global/mcp', edit, (req, reply) =>
    respond(reply, () => extensions.changeMcp(req.body)),
  )
  app.get<{ Querystring: { name?: string } }>('/api/codex/global/mcp-document', auth, (req, reply) =>
    respond(reply, () => extensions.mcpDocument(req.query.name ?? '')),
  )
  app.get<{ Querystring: { name?: string } }>('/api/codex/global/mcp-status', auth, (req, reply) =>
    respond(reply, () => extensions.mcpStatus(req.query.name ?? '')),
  )
  app.post<{ Body: { name?: string } }>('/api/codex/global/mcp-login', edit, (req, reply) =>
    respond(reply, () => extensions.mcpLogin(req.body?.name ?? '')),
  )
  app.get<{ Querystring: { catalog?: string } }>('/api/codex/global/plugins', auth, (req, reply) =>
    respond(reply, () => extensions.plugins(req.query.catalog === 'true')),
  )
  app.put<{ Body: CodexPluginChange }>('/api/codex/global/plugins', edit, (req, reply) =>
    respond(reply, () => extensions.changePlugin(req.body)),
  )
  app.get('/api/codex/global/hooks', auth, (_req, reply) => respond(reply, () => extensions.hooks()))
  app.put<{ Body: CodexHooksChange }>('/api/codex/global/hooks', edit, (req, reply) =>
    respond(reply, () => extensions.changeHooks(req.body)),
  )
}
