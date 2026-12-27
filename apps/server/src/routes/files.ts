import type { FastifyInstance } from 'fastify'
import type { FileEntry } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { requireAuth } from './guards.js'
import {
  listDirectory,
  mountedFilesystemRoots,
  resolveInside,
  workspaceAccessRoots,
  readFileImage,
  readFileText,
  writeFileText,
  createWorkspaceEntry,
  renameWorkspaceFile,
  moveWorkspaceEntry,
  deleteWorkspaceFile,
  WorkspaceError,
} from '../files/workspace.js'
import { gitDiffSnapshot } from '../files/git.js'
import { findWorkspaceFiles, searchWorkspaceContent } from '../files/search.js'
import { sendFileTransfer } from '../files/transfer.js'
import { registerUploadRoutes } from './uploads.js'

/**
 * How much JSON a save may be.
 *
 * Fastify's default is 1 MiB, and it applies before the handler runs — so a
 * 512 KB file, which is what `MAX_FILE_BYTES` allows, is refused with a 413
 * from the framework the moment its text is JSON-escaped (newline-dense files
 * roughly double), and it looks exactly like a client bug.
 */
const SAVE_BODY_LIMIT = 2 * 1024 * 1024

export function registerFileRoutes(app: FastifyInstance, config: Config): void {
  registerUploadRoutes(app, config)
  const auth = { preHandler: requireAuth(config) }
  const accessRoots = () => workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess)

  app.get('/api/files/locations', auth, async () => ({
    data: config.workspaceMountedAccess ? mountedFilesystemRoots() : [],
  }))

  const wrap = async <T>(fn: () => Promise<T>, reply: any): Promise<T | undefined> => {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof WorkspaceError) {
        reply.code(err.status).send(err.code ? { error: err.message, code: err.code } : { error: err.message })
        return undefined
      }
      throw err
    }
  }

  app.get<{ Querystring: { path?: string; hidden?: string } }>('/api/files', auth, async (req, reply) => {
    return wrap(async () => {
      const roots = accessRoots()
      const directory = resolveInside(roots, req.query.path ?? config.workspaceDefaultCwd ?? roots[0] ?? '')
      const data = await listDirectory(roots, directory, { showHidden: req.query.hidden === 'true' })
      return { data, path: directory }
    }, reply)
  })

  app.get<{ Querystring: { path: string } }>('/api/files/content', auth, async (req, reply) => {
    if (!req.query.path) return reply.code(400).send({ error: 'path is required' })
    const result = await wrap(() => readFileText(accessRoots(), req.query.path), reply)
    return result
  })

  app.get<{ Querystring: { path: string } }>('/api/files/image', auth, async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!req.query.path) return reply.code(400).send({ error: 'path is required' })
    const image = await wrap(
      () => readFileImage(accessRoots(), req.query.path, { ifNoneMatch: req.headers['if-none-match'] }),
      reply,
    )
    if (!image) return
    reply.header('Cache-Control', 'private, max-age=0')
    reply.header('ETag', image.etag)
    reply.header('X-Content-Type-Options', 'nosniff')
    if (image.notModified) return reply.code(304).send()
    return reply.type(image.mime).send(image.body)
  })

  for (const kind of ['download', 'video'] as const) {
    app.route<{ Querystring: { path: string } }>({
      method: ['GET', 'HEAD'],
      url: `/api/files/${kind}`,
      ...auth,
      handler: async (req, reply) => {
        if (!req.query.path) return reply.code(400).send({ error: 'path is required' })
        return wrap(
          () =>
            sendFileTransfer(
              accessRoots(),
              req.query.path,
              kind === 'video',
              req.headers.range,
              req.method === 'HEAD',
              reply,
              req.headers['if-none-match'],
            ),
          reply,
        )
      },
    })
  }

  app.post<{ Body: { path?: string; name?: string; type?: FileEntry['type'] } }>(
    '/api/files',
    auth,
    async (req, reply) => {
      const { path, name, type } = req.body ?? {}
      if (typeof path !== 'string' || typeof name !== 'string' || (type !== 'file' && type !== 'directory'))
        return reply.code(400).send({ error: 'directory path, name and entry type are required' })
      const entry = await wrap(() => createWorkspaceEntry(accessRoots(), path, name, type), reply)
      if (entry) return reply.code(201).send(entry)
    },
  )

  app.patch<{ Body: { path?: string; name?: string; directory?: string; type?: FileEntry['type'] } }>(
    '/api/files',
    auth,
    async (req, reply) => {
      const { path, name, directory, type = 'file' } = req.body ?? {}
      if (typeof path !== 'string' || (type !== 'file' && type !== 'directory'))
        return reply.code(400).send({ error: 'path and entry type are required' })
      if (directory !== undefined) {
        if (typeof directory !== 'string' || name !== undefined)
          return reply.code(400).send({ error: 'provide a destination directory or a new name' })
        return wrap(() => moveWorkspaceEntry(accessRoots(), path, directory, type), reply)
      }
      if (typeof name !== 'string') return reply.code(400).send({ error: 'path and name are required' })
      return wrap(() => renameWorkspaceFile(accessRoots(), path, name, type), reply)
    },
  )
  app.delete<{ Body: { path?: string; confirmed?: boolean; type?: FileEntry['type'] } }>(
    '/api/files',
    auth,
    async (req, reply) => {
      const { path, confirmed, type = 'file' } = req.body ?? {}
      if (typeof path !== 'string' || confirmed !== true || (type !== 'file' && type !== 'directory'))
        return reply.code(400).send({ error: 'confirmed file path is required' })
      return wrap(async () => {
        await deleteWorkspaceFile(accessRoots(), path, type)
        return { ok: true }
      }, reply)
    },
  )

  /**
   * Save a file. `PUT`, not `PATCH`: the body is the file's whole new content,
   * and a reader of the route table should be able to see that.
   *
   * Returns the file as it now is on disk — text, bytes and a fresh `rev` — so
   * the client can rebase without a second round trip. That is not a
   * convenience: the server restores the file's line endings, so what came back
   * is not byte-identical to what was sent, and the client has to be told.
   */
  app.put<{ Body: { path?: string; text?: string; rev?: string } }>(
    '/api/files/content',
    { ...auth, bodyLimit: SAVE_BODY_LIMIT },
    async (req, reply) => {
      const { path: filePath, text, rev } = req.body ?? {}
      if (!filePath) return reply.code(400).send({ error: 'path is required' })
      // `typeof`, not truthiness: an empty string is a legitimate save — it is
      // how a file is cleared.
      if (typeof text !== 'string') return reply.code(400).send({ error: 'text is required' })
      const result = await wrap(
        () => writeFileText(accessRoots(), { path: filePath, text, ...(rev ? { rev } : {}) }),
        reply,
      )
      return result
    },
  )

  app.get<{ Querystring: { root?: string; q?: string; limit?: string } }>(
    '/api/files/find',
    auth,
    async (req, reply) => {
      const root = req.query.root || config.workspaceDefaultCwd || config.workspaceRoots[0] || ''
      const limit = req.query.limit ? Number(req.query.limit) : undefined
      return wrap(() => findWorkspaceFiles(accessRoots(), root, req.query.q ?? '', limit), reply)
    },
  )

  app.get<{ Querystring: { root?: string; q?: string; caseSensitive?: string; regex?: string; limit?: string } }>(
    '/api/files/search',
    auth,
    async (req, reply) => {
      const root = req.query.root || config.workspaceDefaultCwd || config.workspaceRoots[0] || ''
      if (!req.query.q?.trim()) return reply.code(400).send({ error: 'q is required' })
      const limit = req.query.limit ? Number(req.query.limit) : undefined
      return wrap(
        () =>
          searchWorkspaceContent(accessRoots(), root, {
            query: req.query.q!,
            caseSensitive: req.query.caseSensitive === 'true',
            regex: req.query.regex === 'true',
            limit,
          }),
        reply,
      )
    },
  )

  app.get<{ Querystring: { root?: string; path?: string } }>('/api/files/diff', auth, async (req, reply) => {
    const root = req.query.root ?? config.workspaceDefaultCwd ?? config.workspaceRoots[0] ?? ''
    return wrap(() => gitDiffSnapshot(accessRoots(), root, { path: req.query.path, includeUntracked: true }), reply)
  })
}
