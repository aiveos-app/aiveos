import { execFile, type ChildProcess } from 'node:child_process'

const DEFAULT_GRACE_MS = 5_000

/**
 * Terminate a child process and (on Windows) its entire process tree without
 * blocking the Node.js event loop.
 *
 * On Windows, spawns `taskkill /PID <pid> /T /F` asynchronously because direct
 * `child.kill()` on a `.cmd` shim or launcher leaves grandchild processes
 * holding ports and files. On POSIX, sends `SIGTERM` and escalates to
 * `SIGKILL` after `graceMs`. All timers and listeners are cleaned up on exit.
 */
export function terminateProcessTree(child: ChildProcess, graceMs = DEFAULT_GRACE_MS): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()

  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.off('exit', finish)
      child.off('close', finish)
      resolve()
    }

    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill(process.platform === 'win32' ? undefined : 'SIGKILL')
        } catch {
          // Process already exited.
        }
      }
      finish()
    }, graceMs)
    timer.unref?.()

    child.once('exit', finish)
    child.once('close', finish)

    if (process.platform === 'win32' && child.pid) {
      execFile(
        'taskkill',
        ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, timeout: Math.min(graceMs, DEFAULT_GRACE_MS) },
        (err) => {
          if (settled) return
          if (err && child.exitCode === null && child.signalCode === null) {
            try {
              child.kill()
            } catch {
              // Process already exited.
            }
          }
        },
      )
      return
    }

    try {
      child.kill('SIGTERM')
    } catch {
      finish()
    }
  })
}
