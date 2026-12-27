import type { WebSocket } from 'ws'
import type { Config } from '../config.js'
import { terminalEnvironment } from './terminalEnv.js'
import {
  dimension,
  loadPty,
  MAX_FRAME_CHARS,
  MAX_PENDING_CHARS,
  SNAPSHOT_SCROLLBACK,
  send,
  sendRaw,
  type ClientMessage,
  type Conn,
  type PtyModule,
  type TerminalRecord,
} from './terminalRuntime.js'

export function createTerminalLifecycle(config: Config, terminals: Map<string, TerminalRecord>) {
  /** Stop the shell and forget its screen. Sockets attached to it are closed. */
  function kill(record: TerminalRecord, reason: string): void {
    terminals.delete(record.id)
    for (const sub of record.subs) sub.dispose()
    record.subs = []
    try {
      record.pty.kill()
    } catch {
      /* already gone */
    }
    try {
      record.mirror.dispose()
    } catch {
      /* already disposed */
    }
    for (const conn of record.conns) conn.socket.close(1000, reason)
    record.conns.clear()
  }

  /**
   * Spawn (or respawn) the shell behind a record.
   *
   * `subs` is replaced rather than added to: a restart must stop listening to
   * the pty it is killing *before* killing it, or the dead shell's `onExit`
   * tears down the record that is supposed to survive it.
   */
  function startShell(record: TerminalRecord, mod: PtyModule, cwd: string, shell: string): void {
    const pty = mod.spawn(shell, [], {
      name: 'xterm-256color',
      cols: record.cols,
      rows: record.rows,
      cwd,
      // ConPTY reports TERM poorly; setting it here gives the shell (and
      // anything it launches) colour support.
      env: terminalEnvironment(config),
      // Windows only. The bundled conpty.dll takes the kill path that closes
      // the input handle, instead of the one that forks a helper process to
      // enumerate console PIDs. That helper fails with "AttachConsole failed"
      // when the server has no console of its own (running detached), which
      // both litters the log and makes every kill wait out its 5s timeout.
      ...(process.platform === 'win32' ? { useConptyDll: true } : {}),
    })

    record.pty = pty
    record.shell = shell
    record.cwd = cwd
    record.mirror.reset()
    record.mirror.resize(record.cols, record.rows)

    const dataSub = pty.onData((data) => {
      // Extremely large frames are dropped rather than buffered: a runaway
      // `yes` should not be able to grow the server's memory unbounded. The
      // mirror is fed the same way, so after such a drop it can disagree with
      // the real screen until something clears it — accepted, and the reason
      // this stays a single frame cap rather than a byte budget.
      if (data.length > MAX_FRAME_CHARS) return
      record.mirror.write(data)
      if (record.conns.size === 0) return
      let serialized: string | undefined
      for (const conn of [...record.conns]) {
        if (conn.ready) {
          serialized ??= JSON.stringify({ type: 'output', data })
          sendRaw(conn.socket, serialized)
        } else if (conn.pendingChars + data.length <= MAX_PENDING_CHARS) {
          conn.pending.push(data)
          conn.pendingChars += data.length
        }
      }
    })

    const exitSub = pty.onExit(({ exitCode }) => {
      // Before the kill, not after: `kill` closes these sockets, and a closed
      // socket cannot carry the reason. Sent the other way round, `exit` never
      // arrives and the client can only report the connection as dropped.
      for (const conn of record.conns) send(conn.socket, { type: 'exit', exitCode })
      kill(record, 'shell exited')
    })

    record.subs = [dataSub, exitSub]
  }

  /**
   * Hand a record to a socket: geometry first, then the screen, then the
   * output that arrived while the screen was being serialized.
   *
   * `attached` says whether this socket joined a shell that was already there
   * or is looking at one that was just created — the only thing the client
   * cannot work out for itself, and the difference between drawing a banner
   * and drawing it over a restored screen.
   */
  function attach(record: TerminalRecord, socket: WebSocket, cols: number, rows: number, attached: boolean): void {
    const sizeChanged = cols !== record.cols || rows !== record.rows
    if (sizeChanged) {
      // Both halves or neither: the mirror is only useful if it wraps exactly
      // where the browser wraps, and the pty resize is what makes a full-screen
      // app (vim, htop) repaint itself for the new size.
      try {
        record.pty.resize(cols, rows)
      } catch {
        /* raced with exit */
      }
      record.mirror.resize(cols, rows)
      record.cols = cols
      record.rows = rows
    }

    const conn: Conn = { socket, ready: false, pending: [], pendingChars: 0, alive: true }
    record.conns.add(conn)
    record.lastActivity = Date.now()
    socket.on('pong', () => {
      conn.alive = true
    })

    send(socket, {
      type: 'ready',
      id: record.id,
      shell: record.shell,
      cwd: record.cwd,
      attached,
      pid: record.pty.pid,
    })

    // The barrier. `mirror.write` parses in a queue, so a callback queued after
    // this one has every byte already enqueued *in front of it* parsed into the
    // screen — which is precisely "the screen as of now". Serializing without
    // it races the parser and ships a screen that is missing its last chunk.
    record.mirror.write('', () => {
      if (!record.conns.has(conn)) return
      send(socket, {
        type: 'snapshot',
        data: record.serialize.serialize({
          scrollback: SNAPSHOT_SCROLLBACK,
          // A full-screen app that was reflowed has painted a frame for the old
          // size, and it is about to repaint (the resize above gave it
          // SIGWINCH). Shipping that frame would paint it over the repaint.
          // Same size: no repaint is coming, so the alt buffer *is* the screen.
          excludeAltBuffer: sizeChanged,
          // Modes carry the alt-buffer switch itself, cursor visibility,
          // bracketed paste… dropping them restores a ragged screen.
          excludeModes: false,
        }),
      })
      for (const chunk of conn.pending) send(socket, { type: 'output', data: chunk })
      conn.pending = []
      conn.pendingChars = 0
      conn.ready = true
    })
  }

  /** Wire a socket to a record: attach, then every message it can send. */
  function hook(socket: WebSocket, record: TerminalRecord, cols: number, rows: number, attached: boolean): void {
    attach(record, socket, cols, rows, attached)

    let detached = false
    const detach = () => {
      if (detached) return
      detached = true
      for (const conn of record.conns) {
        if (conn.socket === socket) record.conns.delete(conn)
      }
      // The idle clock starts when the last client leaves, not when it last
      // typed: a shell sitting behind a tab that was closed hours ago is what
      // the reaper is for.
      record.lastActivity = Date.now()
    }

    socket.on('message', (raw: Buffer) => {
      record.lastActivity = Date.now()
      let msg: ClientMessage
      try {
        msg = JSON.parse(raw.toString())
      } catch {
        return
      }
      switch (msg.type) {
        case 'input':
          if (typeof msg.data === 'string') record.pty.write(msg.data)
          break
        case 'resize': {
          // Reject NaN/Infinity/floats and zero dimensions (which make ConPTY throw).
          if (!Number.isInteger(msg.cols) || !Number.isInteger(msg.rows)) break
          const nextCols = dimension(msg.cols, 500, record.cols)
          const nextRows = dimension(msg.rows, 200, record.rows)
          if (nextCols !== record.cols || nextRows !== record.rows) {
            try {
              record.pty.resize(nextCols, nextRows)
            } catch {
              /* resize raced with exit */
            }
            // The mirror has to follow, or the next snapshot wraps at a width
            // the browser is not using. (Two attached viewers with different
            // sizes is last-writer-wins; with an id per browser tab that is
            // rare enough to leave alone.)
            record.mirror.resize(nextCols, nextRows)
            record.cols = nextCols
            record.rows = nextRows
          }
          break
        }
        case 'restart':
          restart()
          break
        case 'ping':
          send(socket, { type: 'pong' })
          break
      }
    })

    /**
     * Same id, brand-new shell. The id is what the browser remembers, so a
     * restart that minted a new one would look like a reaped terminal.
     */
    function restart(): void {
      if (!config.terminal.enabled) return
      void loadPty()
        .then((mod) => {
          for (const conn of record.conns) {
            // Any client still waiting for a snapshot was waiting for the shell
            // that is about to die; release it rather than leaving it gated.
            conn.ready = true
            conn.pending = []
            conn.pendingChars = 0
          }
          for (const sub of record.subs) sub.dispose()
          record.subs = []
          try {
            record.pty.kill()
          } catch {
            /* already gone */
          }
          startShell(record, mod, record.cwd, record.shell)
          for (const conn of record.conns) {
            send(conn.socket, {
              type: 'ready',
              id: record.id,
              shell: record.shell,
              cwd: record.cwd,
              attached: false,
              pid: record.pty.pid,
            })
          }
        })
        .catch((err) => send(socket, { type: 'error', message: (err as Error).message }))
    }

    socket.on('close', detach)
    socket.on('error', detach)
  }

  return { kill, startShell, hook }
}
