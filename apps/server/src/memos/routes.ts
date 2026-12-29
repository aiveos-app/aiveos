import type { MemoProof, SealedMemoWrite } from '@aiveos/protocol'
import { MemoStoreError } from '@aiveos/protocol/memo-domain'
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteGenericInterface } from 'fastify'
import { RateLimiter } from '../auth/rateLimit.js'
import { MemoStore } from './store.js'
import type { MemoSession } from './grants.js'

export { MemoStore, MemoStoreError }
export type { MemoSession }
export { memoProofMessage } from '@aiveos/protocol/memos'

const IMPORT_BODY_LIMIT = 4 * 1024 * 1024

export interface MemoAccess {
  owner: string
  session: MemoSession
  store: MemoStore
  channel: 'secure' | 'http' | 'denied'
}

export type ResolveMemoAccess = (req: FastifyRequest, reply: FastifyReply) => MemoAccess | undefined

export function registerMemoRoutes(app: FastifyInstance, resolve: ResolveMemoAccess) {
  const limiter = new RateLimiter({ max: 5, windowMs: 60_000, blockMs: 5 * 60_000 })
  function route<R extends RouteGenericInterface = RouteGenericInterface>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    handle: (access: MemoAccess, req: FastifyRequest<R>, reply: FastifyReply) => unknown,
    options: { throttle?: boolean; bodyLimit?: number } = {},
  ) {
    app.route({
      method,
      url: `/api/memos${path}`,
      bodyLimit: options.bodyLimit ?? 8192,
      async handler(req, reply) {
        reply.header('cache-control', 'no-store')
        try {
          const access = resolve(req, reply)
          if (!access) throw new MemoStoreError('unauthorized', 401)
          if (access.channel !== 'secure' && access.channel !== 'http') {
            if (path !== '/index') throw new MemoStoreError('untrusted_origin', 403)
            return reply.send({
              total: 0,
              open: 0,
              trashed: 0,
              byTargetKey: {},
              latestSeq: 0,
              vault: {
                encryption: 'e2ee',
                blocked: 'untrusted_origin',
                locked: true,
                initialized: false,
                state: 'uninitialized',
                hasRecoveryKey: false,
              },
            })
          }
          if (options.throttle) {
            const verdict = limiter.check(access.owner)
            if (!verdict.allowed) {
              reply.header('retry-after', String(Math.ceil(verdict.retryAfterMs / 1000)))
              throw new MemoStoreError('too_many_attempts', 429, { retryAfterMs: verdict.retryAfterMs })
            }
          }
          const response = handle(access, req as FastifyRequest<R>, reply)
          if (options.throttle) limiter.reset(access.owner)
          return response
        } catch (err) {
          if (err instanceof MemoStoreError)
            return reply.code(err.statusCode).send({ error: err.message, ...err.details })
          reply.log.error({ err }, 'Memo operation failed')
          return reply.code(500).send({ error: 'memo_error' })
        }
      },
    })
  }
  route('GET', '/index', ({ store, session, channel }, _req, reply) => {
    const index = store.index(session)
    return reply.send({ ...index, vault: { ...index.vault, httpCompat: channel === 'http' } })
  })
  route('POST', '/vault/lock', ({ store, session }, _req, reply) => {
    store.revokeSession(session.id)
    return reply.send({ status: store.vault.status(session) })
  })
  route('POST', '/sealed/challenge', ({ store, session }, _req, reply) => reply.send(store.vault.challenge(session)))
  route<{ Body: MemoProof }>(
    'POST',
    '/sealed/authorize',
    ({ store, session }, req, reply) => reply.send({ status: store.vault.authorize(session, req.body) }),
    { throttle: true, bodyLimit: 4096 },
  )
  route<{ Querystring: { sinceSeq: string; limit: string } }>('GET', '/sealed/sync', ({ store, session }, req, reply) =>
    reply.send(store.sync(session, Number(req.query.sinceSeq), Number(req.query.limit))),
  )
  route<{ Body: { ids: string[] } }>('POST', '/sealed/read', ({ store, session }, req, reply) =>
    reply.send({ rows: store.read(session, req.body?.ids) }),
  )
  route<{ Body: { rows: SealedMemoWrite[] } }>(
    'POST',
    '/sealed/write',
    ({ store, session }, req, reply) => reply.send(store.write(session, req.body?.rows)),
    { bodyLimit: IMPORT_BODY_LIMIT },
  )
  route<{ Body: { id: string; action: 'delete' | 'restore' | 'purge' } }>(
    'POST',
    '/sealed/trash',
    ({ store, session }, req, reply) => {
      const action = req.body?.action
      if (!['delete', 'restore', 'purge'].includes(action)) throw new MemoStoreError('invalid_memo_action')
      return reply.send(store.trash(session, req.body.id, action))
    },
  )
  route('DELETE', '/sealed/trash', ({ store, session }, _req, reply) => reply.send(store.emptyTrash(session)))
}
