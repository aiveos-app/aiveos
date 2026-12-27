import type { FastifyInstance, FastifyReply } from 'fastify'
import type {
  AgentGlobalCatalog,
  CodexGlobalDocument,
  CodexHooksChange,
  CodexMcpChange,
  CodexMcpDocument,
  CodexMcpSettings,
  CodexMcpStatus,
  CodexPluginChange,
  GlobalSettingsAgent,
} from '@aiveos/protocol'
import type { Config } from '../config.js'
import { CodexGlobalStore, codexGlobalFailure } from '../agents/codexGlobal.js'
import type { CodexExtensions } from '../agents/providerFacades.js'
import { requireAuth } from './guards.js'

interface Documents {
  catalog(): Promise<AgentGlobalCatalog>
  read(id: string): CodexGlobalDocument
  save(id: string, text: string, revision: string): CodexGlobalDocument
  createSkill(name: string, text: string): CodexGlobalDocument
}

type Extensions = Pick<CodexExtensions, 'changeMcp' | 'plugins' | 'changePlugin'> &
  Partial<Pick<CodexExtensions, 'hooks' | 'changeHooks'>> & {
    mcp(scope?: string): Promise<CodexMcpSettings>
    mcpDocument(name: string, scope?: string): Promise<CodexMcpDocument>
    mcpStatus?(name: string, scope?: string): Promise<CodexMcpStatus>
    mcpLogin?(name: string, project?: string): Promise<{ authorizationUrl: string; loginId?: string }>
  }

type McpQuery = { name?: string; project?: string; source?: string }

export function registerCodexGlobalRoutes(
  app: FastifyInstance,
  config: Config,
  store = new CodexGlobalStore(),
  extensions?: CodexExtensions,
): void {
  registerAgentGlobalRoutes(app, config, 'codex', store, extensions)
}

export function registerAgentGlobalRoutes(
  app: FastifyInstance,
  config: Config,
  agent: GlobalSettingsAgent,
  store: Documents,
  extensions?: Extensions,
): void {
  const auth = { preHandler: requireAuth(config) }
  const base = '/api/' + agent + '/global'
  app.addHook('onSend', async (request, reply) => {
    if (request.url.startsWith(base)) reply.header('Cache-Control', 'no-store')
  })
  app.get(base, auth, async (_req, reply) => {
    try {
      return await store.catalog()
    } catch (error) {
      const failure = codexGlobalFailure(error)
      return reply.code(failure.status).send({ error: failure.code })
    }
  })
  app.get<{ Querystring: { id?: string } }>(base + '/document', auth, async (req, reply) => {
    try {
      return store.read(req.query.id ?? '')
    } catch (error) {
      const failure = codexGlobalFailure(error)
      return reply.code(failure.status).send({ error: failure.code })
    }
  })
  app.put<{ Body: { id?: string; text?: string; revision?: string } }>(
    base + '/document',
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
    base + '/skills',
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
  app.get<{ Querystring: McpQuery }>(base + '/mcp', auth, (req, reply) =>
    respond(reply, () => extensions.mcp(req.query.source ?? req.query.project)),
  )
  app.put<{ Body: CodexMcpChange }>(base + '/mcp', edit, (req, reply) =>
    respond(reply, () => extensions.changeMcp(req.body)),
  )
  app.get<{ Querystring: McpQuery }>(base + '/mcp-document', auth, (req, reply) =>
    respond(reply, () => extensions.mcpDocument(req.query.name ?? '', req.query.source ?? req.query.project)),
  )
  const status = extensions.mcpStatus?.bind(extensions)
  if (status) {
    app.get<{ Querystring: McpQuery }>(base + '/mcp-status', auth, (req, reply) =>
      respond(reply, () => status(req.query.name ?? '', req.query.source ?? req.query.project)),
    )
  }
  const login = extensions.mcpLogin?.bind(extensions)
  if (login) {
    app.post<{ Body: { name?: string; project?: string } }>(base + '/mcp-login', edit, (req, reply) =>
      respond(reply, () => login(req.body?.name ?? '', req.body?.project)),
    )
  }
  app.get<{ Querystring: { catalog?: string } }>(base + '/plugins', auth, (req, reply) =>
    respond(reply, () => extensions.plugins(req.query.catalog === 'true')),
  )
  app.put<{ Body: CodexPluginChange }>(base + '/plugins', edit, (req, reply) =>
    respond(reply, () => extensions.changePlugin(req.body)),
  )
  const hooks = extensions.hooks?.bind(extensions)
  const changeHooks = extensions.changeHooks?.bind(extensions)
  if (hooks && changeHooks) {
    app.get(base + '/hooks', auth, (_req, reply) => respond(reply, hooks))
    app.put<{ Body: CodexHooksChange }>(base + '/hooks', edit, (req, reply) =>
      respond(reply, () => changeHooks(req.body)),
    )
  }
}
