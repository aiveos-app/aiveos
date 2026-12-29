import type { CreateMemoRequest, ListMemosQuery, MemoTargetType, UpdateMemoRequest } from '@aiveos/protocol'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { Config } from '../config.js'
import { requireAuth } from '../routes/guards.js'
import { type MemoStore, MemoStoreError } from './store.js'

const TARGET_TYPES = new Set<MemoTargetType>(['runner', 'project', 'session', 'global'])

function parseBoolParam(raw: unknown): boolean | undefined {
  if (raw === '1' || raw === 'true') return true
  if (raw === '0' || raw === 'false') return false
  return undefined
}

function sendMemoError(reply: FastifyReply, err: unknown) {
  if (err instanceof MemoStoreError) {
    return reply.code(err.statusCode).send({ error: err.message })
  }
  const message = err instanceof Error ? err.message : 'memo_error'
  return reply.code(500).send({ error: message })
}

export function registerMemoRoutes(app: FastifyInstance, config: Config, store: MemoStore): void {
  const auth = { preHandler: requireAuth(config) }

  app.get('/api/memos/index', auth, async (_req, reply) => {
    try {
      return reply.send(store.getIndex())
    } catch (err) {
      return sendMemoError(reply, err)
    }
  })

  app.get<{
    Querystring: { runnerId?: string; projectPath?: string; sessionId?: string }
  }>('/api/memos/cascade', auth, async (req, reply) => {
    try {
      return reply.send(
        store.listCascade({
          runnerId: req.query.runnerId ?? '',
          projectPath: req.query.projectPath,
          sessionId: req.query.sessionId,
        }),
      )
    } catch (err) {
      return sendMemoError(reply, err)
    }
  })

  app.get<{
    Querystring: {
      type?: string
      runnerId?: string
      projectPath?: string
      sessionId?: string
      targetKey?: string
      tag?: string
      q?: string
      pinned?: string
      done?: string
      limit?: string
      offset?: string
    }
  }>('/api/memos', auth, async (req, reply) => {
    try {
      const type =
        req.query.type && TARGET_TYPES.has(req.query.type as MemoTargetType)
          ? (req.query.type as MemoTargetType)
          : undefined
      const query: ListMemosQuery = {
        type,
        runnerId: req.query.runnerId,
        projectPath: req.query.projectPath,
        sessionId: req.query.sessionId,
        targetKey: req.query.targetKey,
        tag: req.query.tag,
        q: req.query.q,
        pinned: parseBoolParam(req.query.pinned),
        done: parseBoolParam(req.query.done),
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        offset: req.query.offset ? Number(req.query.offset) : undefined,
      }
      return reply.send(store.list(query))
    } catch (err) {
      return sendMemoError(reply, err)
    }
  })

  app.get<{ Params: { id: string } }>('/api/memos/:id', auth, async (req, reply) => {
    try {
      const memo = store.get(req.params.id)
      if (!memo) return reply.code(404).send({ error: 'memo_not_found' })
      return reply.send({ memo })
    } catch (err) {
      return sendMemoError(reply, err)
    }
  })

  app.post<{ Body: Partial<CreateMemoRequest> }>('/api/memos', auth, async (req, reply) => {
    try {
      const memo = store.create(req.body ?? {})
      return reply.code(201).send({ memo })
    } catch (err) {
      return sendMemoError(reply, err)
    }
  })

  app.patch<{ Params: { id: string }; Body: Partial<UpdateMemoRequest> }>(
    '/api/memos/:id',
    auth,
    async (req, reply) => {
      try {
        const memo = store.update(req.params.id, req.body ?? {})
        return reply.send({ memo })
      } catch (err) {
        return sendMemoError(reply, err)
      }
    },
  )

  app.delete<{ Params: { id: string } }>('/api/memos/:id', auth, async (req, reply) => {
    try {
      const removed = store.delete(req.params.id)
      if (!removed) return reply.code(404).send({ error: 'memo_not_found' })
      return reply.send({ ok: true })
    } catch (err) {
      return sendMemoError(reply, err)
    }
  })
}
