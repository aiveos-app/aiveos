import crypto from 'node:crypto'
import type { FastifyInstance, preHandlerHookHandler } from 'fastify'
import type { CreateRunnerRequest, RenameRunnerRequest, SetRunnerWorkbenchRequest } from '@aiveos/protocol'
import { verifySession } from '../auth/jwt.js'
import { extractSessionToken } from '../auth/requestAuth.js'
import { build } from '../buildInfo.js'
import type { HubTunnelTransport } from '../bots/hubTransport.js'
import type { Config } from '../config.js'
import { ReconnectWindow } from './reconnectWindow.js'
import { tokenHash, type HubRunnerEntry, type HubWorkbenchPeer } from './runnerAuth.js'
import type { RunnerStore } from './runnerStore.js'
import { RunnerTunnel } from './tunnel.js'
import { RunnerUploadTunnel } from './uploadTunnel.js'
import { PROTOCOL, WORKBENCH_P2P_HEADER } from './wire.js'

export interface HubManagementDeps {
  config: Config
  auth: { preHandler: preHandlerHookHandler }
  defaultRunner: string
  entries: Map<string, HubRunnerEntry>
  remoteIds: Set<string>
  localEntry: HubRunnerEntry | undefined
  runnerStore?: RunnerStore
  workbenchPeers: Map<string, HubWorkbenchPeer>
  closeWorkbenchPeers: (match: (peer: HubWorkbenchPeer) => boolean) => void
  hubBotTransport: HubTunnelTransport
  onRunnerNotify?: (runnerId: string, runnerName: string, rawPayload: string) => void
}

export function registerHubManagementRoutes(app: FastifyInstance, deps: HubManagementDeps): void {
  const {
    config,
    auth,
    defaultRunner,
    entries,
    remoteIds,
    localEntry,
    runnerStore,
    workbenchPeers,
    closeWorkbenchPeers,
    hubBotTransport,
    onRunnerNotify,
  } = deps

  app.get('/api/hub', (_req, reply) => {
    reply.header('cache-control', 'no-store')
    return {
      mode: 'hub',
      protocol: PROTOCOL,
      build,
      defaultRunnerOnline: entries.get(defaultRunner)?.tunnel?.socket.readyState === 1,
    }
  })

  app.get('/api/runners', auth, (req, reply) => {
    const retained = new Map<string, string[]>()
    const session = extractSessionToken(req)
    for (const [id, peer] of workbenchPeers) {
      if (!peer.lease || peer.session !== session || peer.expires <= Date.now()) continue
      const ids = retained.get(peer.runner) ?? []
      ids.push(id)
      retained.set(peer.runner, ids)
    }
    reply.header('cache-control', 'no-store')
    return {
      default: defaultRunner,
      data: [...entries.values()].map((entry) => {
        const { spec, tunnel, lastSeen } = entry
        const managed = remoteIds.has(spec.id)
        return {
          id: spec.id,
          name: spec.name,
          online: tunnel?.socket.readyState === 1,
          ...(tunnel?.socket.readyState !== 1 && retained.has(spec.id)
            ? { offlinePeerIds: retained.get(spec.id) }
            : {}),
          lastSeen,
          ...(tunnel?.socket.readyState === 1 && tunnel.workbenchP2p ? { workbenchP2p: true } : {}),
          ...(managed ? { managed: true } : {}),
          ...(runnerStore && (managed || entry === localEntry)
            ? { workbenchEnabled: spec.workbenchEnabled !== false }
            : {}),
        }
      }),
    }
  })

  if (runnerStore) {
    const store = runnerStore
    // The store attaches the underlying fs error as `cause`; log it before the
    // client only sees the stable code. Without this a read-only mount is
    // invisible in `docker logs`.
    const write = <T>(action: () => T): T => {
      try {
        return action()
      } catch (error) {
        const cause = (error as { cause?: unknown }).cause
        if (cause) app.log.warn({ err: cause }, 'runner credential store failed')
        throw error
      }
    }

    app.post<{ Body: Partial<CreateRunnerRequest> }>('/api/runners', auth, async (req, reply) => {
      if (entries.size >= 200) throw Object.assign(new Error('runner_limit'), { statusCode: 409 })
      const created = write(() =>
        store.create(typeof req.body?.name === 'string' ? req.body.name : '', (id) => entries.has(id)),
      )
      entries.set(created.spec.id, {
        spec: created.spec,
        reconnect: new ReconnectWindow(),
        tunnel: undefined,
        uploads: undefined,
        lastSeen: null,
      })
      remoteIds.add(created.spec.id)
      app.log.info({ runner: created.spec.id }, 'runner credential created')
      reply.header('cache-control', 'no-store')
      return reply.code(201).send({ id: created.spec.id, name: created.spec.name, token: created.token })
    })

    app.post<{ Params: { id: string } }>('/api/runners/:id/token', auth, async (req, reply) => {
      const id = req.params.id
      const entry = entries.get(id)
      if (!entry || !remoteIds.has(id)) throw Object.assign(new Error('runner_not_found'), { statusCode: 404 })
      // Persist the new hash before touching anything: a read-only file must
      // leave the old token working rather than silently invalidating it.
      const rotated = write(() => store.refresh(id))
      entry.reconnect.finish()
      entry.spec = rotated.spec
      // The old token is dead from here. Drop a live runner so a revoked
      // credential cannot keep executing work until it happens to reconnect.
      closeWorkbenchPeers((peer) => peer.runner === id)
      entry.tunnel?.socket.close(1008, 'credential rotated')
      entry.uploads?.socket.terminate()
      app.log.info({ runner: id }, 'runner credential rotated')
      reply.header('cache-control', 'no-store')
      return { id, name: rotated.spec.name, token: rotated.token }
    })

    app.patch<{ Params: { id: string }; Body: Partial<RenameRunnerRequest> }>('/api/runners/:id', auth, async (req) => {
      const { id } = req.params
      const entry = entries.get(id)
      if (!entry || (!remoteIds.has(id) && entry !== localEntry)) {
        throw Object.assign(new Error('runner_not_found'), { statusCode: 404 })
      }
      entry.spec = write(() =>
        entry === localEntry
          ? { ...entry.spec, name: store.renameLocal(id, req.body?.name) }
          : store.rename(id, req.body?.name),
      )
      return { id, name: entry.spec.name }
    })

    app.patch<{ Params: { id: string }; Body: Partial<SetRunnerWorkbenchRequest> }>(
      '/api/runners/:id/workbench',
      auth,
      async (req) => {
        const { id } = req.params
        const entry = entries.get(id)
        if (!entry || (!remoteIds.has(id) && entry !== localEntry)) {
          throw Object.assign(new Error('runner_not_found'), { statusCode: 404 })
        }
        const workbenchEnabled = req.body?.workbenchEnabled
        if (typeof workbenchEnabled !== 'boolean') {
          throw Object.assign(new Error('invalid_workbench_enabled'), { statusCode: 400 })
        }
        entry.spec = write(() =>
          entry === localEntry
            ? store.setLocalWorkbenchEnabled(entry.spec, workbenchEnabled)
            : store.setWorkbenchEnabled(id, workbenchEnabled),
        )
        if (!workbenchEnabled) closeWorkbenchPeers((peer) => peer.runner === id)
        return { workbenchEnabled }
      },
    )

    app.delete<{ Params: { id: string } }>('/api/runners/:id', auth, async (req) => {
      const id = req.params.id
      if (!entries.has(id) || !remoteIds.has(id))
        throw Object.assign(new Error('runner_not_found'), { statusCode: 404 })
      // With AIVEOS_DEFAULT_RUNNER=off the default is a stored runner;
      // removing it would leave `specs` empty and the Hub without an executor.
      if (id === defaultRunner) throw Object.assign(new Error('runner_default'), { statusCode: 409 })
      write(() => store.remove(id))
      const entry = entries.get(id)
      closeWorkbenchPeers((peer) => peer.runner === id)
      entry?.reconnect.finish()
      entry?.tunnel?.socket.close(1008, 'runner deleted')
      entry?.uploads?.socket.terminate()
      entries.delete(id)
      remoteIds.delete(id)
      app.log.info({ runner: id }, 'runner credential deleted')
      return { ok: true }
    })
  }

  for (const uploading of [false, true]) {
    app.get(
      uploading ? '/runner/uploads' : '/runner/connect',
      {
        websocket: true,
        preValidation: async (req, reply) => {
          const id = req.headers['x-runner-id']
          const entry = typeof id === 'string' ? entries.get(id) : undefined
          const token = req.headers.authorization?.replace(/^Bearer /, '')
          if (
            !entry ||
            !token ||
            token.length < 32 ||
            !crypto.timingSafeEqual(Buffer.from(tokenHash(token), 'hex'), Buffer.from(entry.spec.tokenHash, 'hex'))
          )
            return reply.code(401).send({ error: 'invalid_runner_credentials' })
          if (req.headers['sec-websocket-protocol'] !== PROTOCOL)
            return reply.code(426).send({ error: 'runner_protocol_mismatch' })
          // A new process must not silently replace an active executor with the same identity.
          if ((uploading ? entry.uploads : entry.tunnel)?.socket.readyState === 1)
            return reply.code(409).send({ error: 'runner_already_connected' })
        },
      },
      (socket, req) => {
        const entry = entries.get(req.headers['x-runner-id'] as string)!
        if ((uploading ? entry.uploads : entry.tunnel)?.socket.readyState === 1) {
          socket.close(1008, 'duplicate runner')
          return
        }
        if (uploading) entry.uploads = new RunnerUploadTunnel(socket)
        else {
          const tunnel = new RunnerTunnel(
            socket,
            req.headers[WORKBENCH_P2P_HEADER] === '1',
            (id) => {
              if (workbenchPeers.get(id)?.tunnel === tunnel) workbenchPeers.delete(id)
            },
            (payload) => onRunnerNotify?.(entry.spec.id, entry.spec.name, payload),
          )
          entry.tunnel = tunnel
          entry.reconnect.finish(tunnel)
          hubBotTransport.onRunnerConnected(entry.spec.id)
          tunnel.supportsLease = req.headers['x-aiveos-peer-lease'] === '1'
          if (tunnel.supportsLease)
            socket.on('ping', (raw) => {
              const match = /^lease:([a-f0-9-]{36}):([a-f0-9-]{36})$/.exec(raw.toString())
              if (!match || entry.tunnel !== tunnel) return
              const [, id, nonce] = match
              const peer = workbenchPeers.get(id)
              const allowed =
                peer?.lease &&
                peer.runner === entry.spec.id &&
                peer.expires > Date.now() &&
                entry.spec.workbenchEnabled !== false &&
                (config.authDisabled || verifySession(config, peer.session))
              if (allowed && peer) {
                peer.tunnel = tunnel
                peer.expires = Date.now() + 300_000
              }
              socket.pong((allowed ? 'grant:' : 'deny:') + id + ':' + nonce)
            })
          socket.on('close', () => {
            for (const [id, peer] of workbenchPeers)
              if (peer.tunnel === tunnel && !peer.lease) workbenchPeers.delete(id)
          })
          entry.lastSeen = Date.now()
        }
        let missed = 0
        socket.on('pong', () => {
          missed = 0
          if (!uploading) entry.lastSeen = Date.now()
        })
        const heartbeat = setInterval(() => {
          if (missed >= 2) socket.terminate()
          else {
            missed++
            socket.ping()
          }
        }, 10_000)
        heartbeat.unref()
        socket.on('close', (code) => {
          clearInterval(heartbeat)
          if (uploading && entry.uploads?.socket === socket) entry.uploads = undefined
          else if (!uploading && entry.tunnel?.socket === socket) {
            entry.tunnel = undefined
            hubBotTransport.onRunnerDisconnected(entry.spec.id)
            if (code === 1008) entry.reconnect.finish()
            else entry.reconnect.start()
            app.log.info({ runner: entry.spec.id, code, missed }, 'runner control disconnected')
          }
        })
      },
    )
  }
}
