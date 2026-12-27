import fs from 'node:fs'
import path from 'node:path'

let tempCounter = 0

/**
 * Atomically replace `file` using a process- and call-unique temp filename,
 * cleaning up the temp file in `finally` if write or rename fails.
 */
export function writeAtomicSync(file: string, contents: string, opts?: { mode?: number }): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${tempCounter++}.tmp`
  let renamed = false
  try {
    fs.writeFileSync(tmp, contents, { mode: opts?.mode ?? 0o600 })
    fs.renameSync(tmp, file)
    renamed = true
  } finally {
    if (!renamed) {
      try {
        fs.rmSync(tmp, { force: true })
      } catch {
        // Best-effort cleanup of temp file.
      }
    }
  }
}

/** Serialize `value` as JSON and atomically replace `file`. */
export function writeJsonAtomicSync(file: string, value: unknown, opts?: { mode?: number; space?: number }): void {
  writeAtomicSync(file, JSON.stringify(value, null, opts?.space), opts)
}
