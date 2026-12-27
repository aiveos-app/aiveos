/**
 * Direct PTY bridge: a real shell on the host, streamed to the browser.
 *
 * This is a strictly larger capability than the agent itself — the agent at
 * least has a sandbox policy, whereas this is an unrestricted shell — so it
 * sits behind the same session cookie as everything else, is capped in
 * concurrency, and can be switched off entirely with AIVEOS_TERMINAL=off.
 *
 * The shell belongs to the *terminal*, not to the socket. A socket closing —
 * the phone navigated to another tab, the browser reloaded, the network
 * dropped — only detaches: the PTY keeps running and a reconnecting client
 * attaches to it and gets the screen back as a snapshot.
 */
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { IPty } from 'node-pty'
import { SerializeAddon } from '@xterm/addon-serialize'
import { verifySession } from '../auth/jwt.js'
import { extractSessionToken } from '../auth/requestAuth.js'
import type { SocketSessionTracker } from '../auth/socketTracker.js'
import type { Config } from '../config.js'
import { resolveDirectory, workspaceAccessRoots } from '../files/workspace.js'
import {
  clearTerminalShellsCache,
  dimension,
  HEARTBEAT_MS,
  loadMirror,
  loadPty,
  MAX_SESSIONS,
  SNAPSHOT_SCROLLBACK,
  SWEEP_MS,
  send,
  terminalAvailability,
  terminalShells,
  type MirrorCtor,
  type PtyModule,
  type TerminalRecord,
} from './terminalRuntime.js'
import { createTerminalLifecycle } from './terminalSession.js'

export { clearTerminalShellsCache, terminalAvailability, terminalShells }

export function registerTerminal(app: FastifyInstance, config: Config, socketTracker?: SocketSessionTracker): void {
  const terminals = new Map<string, TerminalRecord>()
  const { kill, startShell, hook } = createTerminalLifecycle(config, terminals)

  app.get<{ Querystring: { id?: string; cwd?: string; cols?: string; rows?: string; shell?: string } }>(
    '/ws/terminal',
    { websocket: true },
    async (socket, req) => {
      const token = extractSessionToken(req)
      if (!config.authDisabled) {
        if (!verifySession(config, token)) {
          socket.close(4401, 'unauthorized')
          return
        }
      }
      socketTracker?.track(socket, token)

      const fail = (message: string, code = 4400) => {
        send(socket, { type: 'error', message })
        socket.close(code, 'unavailable')
      }

      if (!config.terminal.enabled) {
        fail('终端已在服务端关闭')
        return
      }

      const cols = dimension(req.query.cols, 500, 80)
      const rows = dimension(req.query.rows, 200, 24)

      // An id that names a live shell is an attach. An id nobody knows — the
      // record was reaped, or the server restarted under it — is not an error:
      // the client gets a new shell and learns the new id from `ready`.
      const found = req.query.id ? terminals.get(req.query.id) : undefined
      if (found) {
        hook(socket, found, cols, rows, true)
        return
      }

      const shell = req.query.shell || config.terminal.shell
      if (shell !== config.terminal.shell && !(await terminalShells(config)).includes(shell)) {
        fail('所选 Shell 不可用')
        return
      }

      let cwd: string
      try {
        cwd = await resolveDirectory(
          workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess),
          req.query.cwd ?? config.workspaceDefaultCwd ?? config.workspaceRoots[0] ?? process.cwd(),
        )
      } catch (err) {
        fail((err as Error).message)
        return
      }

      // Only *new* shells are capped. Attaching is not a new shell, and a cap
      // that counted tabs was always a lie once a tab could leave and come back.
      if (terminals.size >= MAX_SESSIONS) {
        const idlest = [...terminals.values()]
          .filter((record) => record.conns.size === 0)
          .sort((a, b) => a.lastActivity - b.lastActivity)[0]
        if (!idlest) {
          fail(`同时最多 ${MAX_SESSIONS} 个终端，请先关闭其他终端后重连`)
          return
        }
        app.log.info({ id: idlest.id }, 'terminal evicted to make room')
        kill(idlest, 'evicted')
      }

      let mod: PtyModule
      let Mirror: MirrorCtor
      try {
        ;[mod, Mirror] = await Promise.all([loadPty(), loadMirror()])
      } catch (err) {
        fail((err as Error).message)
        return
      }

      const record: TerminalRecord = {
        id: randomUUID(),
        pty: null as unknown as IPty,
        // Constructed with the geometry because cols/rows are init-only
        // options: the mirror has to be the same width as the pty from the
        // first byte, and `attach` is the only other place that may change it.
        mirror: new Mirror({ cols, rows, scrollback: SNAPSHOT_SCROLLBACK, allowProposedApi: true }),
        serialize: new SerializeAddon(),
        subs: [],
        conns: new Set(),
        cols,
        rows,
        shell,
        cwd,
        lastActivity: Date.now(),
      }
      // The addon's typings ask for the browser terminal, which the headless
      // one is not assignable to (it has no DOM to be missing). Same parser,
      // same buffer, no renderer — which is all `serialize()` reads.
      record.serialize.activate(record.mirror as unknown as Parameters<SerializeAddon['activate']>[0])
      terminals.set(record.id, record)

      try {
        startShell(record, mod, cwd, shell)
      } catch (err) {
        terminals.delete(record.id)
        record.mirror.dispose()
        fail((err as Error).message)
        return
      }

      // A new record, whether the id was absent or one the server has since
      // forgotten. Both are "here is a shell for you", not "here is yours back".
      hook(socket, record, cols, rows, false)
    },
  )

  // ------------------------------------------------------------------ reap & liveness

  const heartbeat = setInterval(() => {
    for (const record of terminals.values()) {
      for (const conn of [...record.conns]) {
        if (!conn.alive) {
          record.conns.delete(conn)
          record.lastActivity = Date.now()
          conn.socket.terminate()
          continue
        }
        conn.alive = false
        try {
          conn.socket.ping()
        } catch {
          /* ignored */
        }
      }
    }
  }, HEARTBEAT_MS)
  heartbeat.unref?.()

  const reaper = setInterval(() => {
    const now = Date.now()
    for (const record of [...terminals.values()]) {
      // Unattached only, and not "nobody typed": a build that has been printing
      // for twenty minutes with the phone in a pocket is exactly what must
      // survive, and an open tab keeps its shell by pinging.
      if (record.conns.size === 0 && now - record.lastActivity > config.terminal.idleTimeoutMs) {
        app.log.info({ id: record.id }, 'terminal idled out')
        kill(record, 'idle')
      }
    }
  }, SWEEP_MS)
  reaper.unref?.()

  app.addHook('onClose', async () => {
    clearInterval(heartbeat)
    clearInterval(reaper)
    for (const record of [...terminals.values()]) kill(record, 'server shutting down')
  })
}
