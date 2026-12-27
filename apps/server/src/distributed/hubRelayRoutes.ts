import crypto from 'node:crypto'
import type { FastifyInstance, preHandlerHookHandler } from 'fastify'
import { FILE_UPLOAD_CHUNK_BYTES, FILE_UPLOAD_ID } from '@aiveos/protocol/file-upload'
import { extractSessionToken, stripTicketQuery } from '../auth/requestAuth.js'
import type { Config } from '../config.js'
import { requireAuth } from '../routes/guards.js'
import { isolatePreview } from '../routes/previewGateway.js'
import { relayFileTransfer } from './fileTransfer.js'
import type { HubClientSocket, HubRunnerEntry, HubWorkbenchPeer } from './runnerAuth.js'
import type { RunnerTunnel } from './tunnel.js'
import type { RunnerUploadTunnel } from './uploadTunnel.js'
import {
  allowedPath,
  MAX_BODY,
  RESPONSE_HEADERS,
  validWorkbenchOffer,
  WORKBENCH_PEER_BODY_LIMIT,
  WORKBENCH_PEER_PATH,
} from './wire.js'

export interface HubRelayDeps {
  config: Config
  auth: { preHandler: preHandlerHookHandler }
  entries: Map<string, HubRunnerEntry>
  workbenchPeers: Map<string, HubWorkbenchPeer>
  clientSockets: Set<HubClientSocket>
  tunnelFor: (runner: string) => RunnerTunnel
  readyTunnel: (runner: string, signal?: AbortSignal) => Promise<RunnerTunnel>
  readFromRunner: (
    runner: string,
    path: string,
    signal: AbortSignal,
  ) => Promise<{ status: number; headers: Record<string, string>; body: string }>
}

export async function registerHubRelayRoutes(app: FastifyInstance, deps: HubRelayDeps): Promise<void> {
  const { config, auth, entries, workbenchPeers, clientSockets, tunnelFor, readyTunnel, readFromRunner } = deps

  app.post<{ Params: { runner: string }; Body: { sdp?: unknown; lease?: number } }>(
    `/r/:runner${WORKBENCH_PEER_PATH}`,
    { ...auth, bodyLimit: WORKBENCH_PEER_BODY_LIMIT },
    async (req, reply) => {
      reply.header('cache-control', 'no-store')
      const { runner } = req.params
      const tunnel = await readyTunnel(runner)
      if (reply.raw.destroyed) return
      if (!tunnel.workbenchP2p) return reply.code(404).send({ error: 'workbench_webrtc_unavailable' })
      if (entries.get(runner)?.spec.workbenchEnabled === false)
        return reply.code(403).send({ error: 'runner_workbench_disabled' })
      const sdp = req.body?.sdp
      if (!validWorkbenchOffer(sdp)) return reply.code(400).send({ error: 'workbench_bad_offer' })
      const id = crypto.randomUUID()
      const lease = tunnel.supportsLease && req.body?.lease === 1
      const peer = { runner, tunnel, session: extractSessionToken(req), lease, expires: Date.now() + 300_000 }
      workbenchPeers.set(id, peer)
      const cancel = () => {
        if (workbenchPeers.delete(id)) tunnel.closeWorkbenchPeer(id)
      }
      const onResponseClose = () => {
        if (!reply.raw.writableFinished) cancel()
      }
      reply.raw.once('close', onResponseClose)
      try {
        const response = await tunnel.openWorkbenchPeer(id, sdp, lease)
        const body = Buffer.from(response.body, 'base64')
        if (response.status >= 400) {
          cancel()
          return reply.code(response.status).type('application/json').send(body)
        }
        if (workbenchPeers.get(id) !== peer) return reply.code(410).send({ error: 'workbench_peer_closed' })
        const answer: { sdp?: unknown } | null = JSON.parse(body.toString())
        if (typeof answer?.sdp !== 'string') throw new Error('invalid workbench answer')
        return reply.code(201).send({ id, sdp: answer.sdp, lease: lease ? 1 : undefined })
      } catch (error) {
        cancel()
        throw error
      }
    },
  )

  app.delete<{ Params: { runner: string; id: string } }>(
    `/r/:runner${WORKBENCH_PEER_PATH}/:id`,
    auth,
    async (req, reply) => {
      const { runner, id } = req.params
      const peer = workbenchPeers.get(id)
      if (peer && peer.runner === runner && extractSessionToken(req) === peer.session) {
        workbenchPeers.delete(id)
        peer.tunnel.closeWorkbenchPeer(id)
      }
      return reply.header('cache-control', 'no-store').code(204).send()
    },
  )

  await app.register(async (relay) => {
    relay.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) =>
      done(null, body),
    )
    const reserved = new WeakMap<object, RunnerUploadTunnel>()
    relay.put<{
      Params: { runner: string; id: string }
      Querystring: { offset?: string }
      Body: Buffer
    }>(
      '/r/:runner/api/files/uploads/:id/chunk',
      {
        bodyLimit: FILE_UPLOAD_CHUNK_BYTES,
        onRequest: [
          requireAuth(config),
          async (req, reply) => {
            if (!FILE_UPLOAD_ID.test(req.params.id)) return reply.code(400).send({ error: 'upload_invalid_id' })
            const entry = entries.get(req.params.runner)
            if (!entry) return reply.code(404).send({ error: 'unknown_runner' })
            if (!entry.uploads || entry.uploads.socket.readyState !== 1)
              return reply.code(503).send({ error: 'upload_tunnel_disconnected' })
            const release = entry.uploads.reserve()
            reserved.set(req, entry.uploads)
            reply.raw.once('finish', release)
            reply.raw.once('close', release)
          },
        ],
      },
      async (req, reply) => {
        const offset = Number(req.query.offset ?? NaN)
        if (!Number.isSafeInteger(offset) || offset < 0 || !Buffer.isBuffer(req.body) || !req.body.length) {
          return reply.code(400).send({ error: 'upload_invalid_chunk' })
        }
        const tunnel = reserved.get(req)
        if (!tunnel) return reply.code(503).send({ error: 'upload_tunnel_disconnected' })
        const result = await tunnel.send(req.params.id, offset, req.body)
        return reply.header('cache-control', 'no-store').code(result.status).send(result.body)
      },
    )
  })

  for (const kind of ['download', 'video'] as const) {
    app.route<{ Params: { runner: string }; Querystring: { path?: string } }>({
      method: ['GET', 'HEAD'],
      url: `/r/:runner/api/files/${kind}`,
      ...auth,
      handler: async (req, reply) => {
        if (typeof req.query.path !== 'string' || !req.query.path)
          return reply.code(400).send({ error: 'path is required' })
        const query = new URLSearchParams({ path: req.query.path })
        return relayFileTransfer(
          await readyTunnel(req.params.runner),
          `/api/files/${kind}?${query}`,
          req.headers.range,
          req.method === 'HEAD',
          reply,
        )
      },
    })
  }

  await app.register(async (proxy) => {
    // Forward JSON request bodies as raw bytes without parse -> JSON.stringify round-trip.
    proxy.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
    proxy.route<{ Params: { runner: string; '*': string } }>({
      method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
      url: '/r/:runner/api/*',
      bodyLimit: MAX_BODY,
      ...auth,
      handler: async (req, reply) => {
        let path = stripTicketQuery(
          `/api/${req.params['*']}${req.raw.url?.includes('?') ? req.raw.url.slice(req.raw.url.indexOf('?')) : ''}`,
        )
        if (path.startsWith('/api/memory-source/') || path.startsWith('/api/bot-peer/') || !allowedPath(path))
          return reply.code(404).send({ error: 'path_not_allowed' })
        // Pass the Hub-scoped mount prefix to preview routes so HTML base/src/href and redirects stay scoped to this runner.
        const previewMatch = path.match(/^\/api\/preview\/(\d{4,5})(?:\/|\?|$)/)
        if (previewMatch) {
          isolatePreview(reply)
          const prefix = `/r/${req.params.runner}/api/preview/${previewMatch[1]}`
          const sep = path.includes('?') ? '&' : '?'
          path = `${path}${sep}__aiveos_prefix=${encodeURIComponent(prefix)}`
        }
        const body =
          req.body === undefined || (Buffer.isBuffer(req.body) && req.body.length === 0)
            ? undefined
            : Buffer.isBuffer(req.body)
              ? req.body.toString('base64')
              : typeof req.body === 'string'
                ? Buffer.from(req.body).toString('base64')
                : Buffer.from(JSON.stringify(req.body)).toString('base64')
        const controller = req.method === 'GET' ? new AbortController() : undefined
        if (controller)
          reply.raw.once('close', () => {
            if (!reply.raw.writableFinished) controller.abort()
          })
        const runner = req.params.runner
        const response = controller
          ? await readFromRunner(runner, path, controller.signal)
          : await tunnelFor(runner).request(req.method, path, body)
        for (const name of RESPONSE_HEADERS) if (response.headers[name]) reply.header(name, response.headers[name])
        // Failures must never become permanent cached image misses.
        if (response.status >= 400) reply.header('cache-control', 'no-store')
        return reply.code(response.status).send(Buffer.from(response.body, 'base64'))
      },
    })
  })

  for (const endpoint of ['/r/:runner/ws', '/r/:runner/ws/terminal']) {
    app.get<{ Params: { runner: string } }>(endpoint, { websocket: true, ...auth }, (socket, req) => {
      const tracked = { socket, session: extractSessionToken(req) }
      clientSockets.add(tracked)
      socket.on('close', () => clientSockets.delete(tracked))
      socket.on('error', () => clientSockets.delete(tracked))
      try {
        const path = req.raw.url!.replace(/^\/r\/[^/]+/, '')
        if (!allowedPath(path, true)) {
          socket.close(1008, 'path not allowed')
          return
        }
        tunnelFor(req.params.runner).open(socket, path)
      } catch {
        socket.close(1013, 'runner unavailable')
      }
    })
  }
}
