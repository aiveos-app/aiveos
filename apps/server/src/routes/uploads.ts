import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  FILE_UPLOAD_CHUNK_BYTES,
  FILE_UPLOAD_CONCURRENCY,
  type FileUploadPolicy,
  type FileUploadRequest,
  type FileUploadSource,
} from '@aiveos/protocol/file-upload'
import type { Config } from '../config.js'
import { FileUploadStore, uploadFailure } from '../files/uploads.js'
import { UploadPeers } from '../files/uploadPeer.js'
import { workspaceAccessRoots, WorkspaceError } from '../files/workspace.js'
import { requireAuth } from './guards.js'

const base = '/api/files/uploads'

export function registerUploadRoutes(app: FastifyInstance, config: Config): void {
  if (!config.stateDir) return
  const store = new FileUploadStore(config.stateDir, () =>
    workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess),
  )
  const peers = new UploadPeers(store)
  const cleanup = () => void store.expire().catch(() => undefined)
  const interval = setInterval(cleanup, 60 * 60 * 1000)
  interval.unref()
  app.addHook('onClose', async () => {
    clearInterval(interval)
    peers.close()
    await store.close()
  })
  cleanup()

  async function respond<T>(reply: FastifyReply, run: () => Promise<T>) {
    reply.header('cache-control', 'no-store')
    try {
      return await run()
    } catch (error) {
      const failure = uploadFailure(error)
      return reply.code(failure.status).send(failure.body)
    }
  }

  void app.register(async (upload) => {
    upload.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) =>
      done(null, body),
    )
    const auth = { onRequest: requireAuth(config) }
    let receiving = 0
    const chunkAuth = {
      onRequest: [
        auth.onRequest,
        async (_req: FastifyRequest, reply: FastifyReply) => {
          if (receiving >= FILE_UPLOAD_CONCURRENCY) return reply.code(429).send({ error: 'upload_busy' })
          receiving += 1
          let released = false
          const release = () => {
            if (released) return
            released = true
            receiving -= 1
          }
          reply.raw.once('finish', release)
          reply.raw.once('close', release)
        },
      ],
    }
    upload.get(base + '/capabilities', auth, (_req, reply) =>
      respond(reply, async () => ({
        chunkBytes: FILE_UPLOAD_CHUNK_BYTES,
        webRtc: await peers.available(),
      })),
    )
    upload.post<{ Body: { directory: string; entries: FileUploadSource[] } }>(base + '/check', auth, (req, reply) =>
      respond(reply, async () => ({ conflicts: await store.check(req.body?.directory, req.body?.entries) })),
    )
    upload.post<{ Body: FileUploadRequest }>(base, auth, (req, reply) => respond(reply, () => store.start(req.body)))
    upload.post<{ Body: { sdp?: string } }>(base + '/peer', { ...auth, bodyLimit: 128 * 1024 }, (req, reply) =>
      respond(reply, async () => ({ sdp: await peers.answer(req.body?.sdp) })),
    )
    upload.get<{ Params: { id: string } }>(base + '/:id', auth, (req, reply) =>
      respond(reply, () => store.status(req.params.id)),
    )
    upload.delete<{ Params: { id: string } }>(base + '/:id', auth, (req, reply) =>
      respond(reply, () => store.cancel(req.params.id)),
    )
    upload.post<{ Params: { id: string }; Body: { policy?: FileUploadPolicy } }>(
      base + '/:id/complete',
      auth,
      (req, reply) => respond(reply, () => store.complete(req.params.id, req.body?.policy)),
    )
    upload.put<{ Params: { id: string }; Querystring: { offset?: string }; Body: Buffer }>(
      base + '/:id/chunk',
      { ...chunkAuth, bodyLimit: FILE_UPLOAD_CHUNK_BYTES },
      (req, reply) =>
        respond(reply, async () => {
          if (!Buffer.isBuffer(req.body))
            throw new WorkspaceError('binary data required', 415, 'upload_binary_required')
          return store.append(req.params.id, Number(req.query.offset ?? NaN), req.body)
        }),
    )
    // The embedded transport forwards JSON requests through its managed connection.
    upload.put<{ Params: { id: string }; Querystring: { offset?: string }; Body: { data?: string } }>(
      base + '/:id/chunk-json',
      { ...chunkAuth, bodyLimit: 1024 * 1024 },
      (req, reply) =>
        respond(reply, async () => {
          const data = req.body?.data
          if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0)
            throw new WorkspaceError('invalid chunk', 400, 'upload_invalid_chunk')
          return store.append(req.params.id, Number(req.query.offset ?? NaN), Buffer.from(data, 'base64'))
        }),
    )
  })
}
