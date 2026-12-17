import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { SessionColor } from '@aiveos/protocol'

const palette = new Set<SessionColor>(['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'])

// Match the Runner's session routing key. A managed conversation keeps its ID across Agent changes.
export class SessionColors {
  private file: string
  private values = new Map<string, SessionColor>()
  private readable = true
  onChange?: (id: string, color: SessionColor | null) => void

  constructor(directory: string) {
    this.file = path.join(directory, 'session-colors.json')
    try {
      const saved: Record<string, SessionColor> = JSON.parse(readFileSync(this.file, 'utf8'))
      for (const [id, color] of Object.entries(saved)) if (palette.has(color)) this.values.set(id, color)
    } catch (err) {
      // A damaged preferences file must not prevent the Runner from starting or be overwritten.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.readable = false
    }
  }

  snapshot() {
    return Object.fromEntries(this.values)
  }

  set(id: string, color: SessionColor | null) {
    if (!this.readable) throw new Error('Session color preferences unavailable')
    if (typeof id !== 'string' || !id || id.length > 256 || (color !== null && !palette.has(color)))
      throw new Error('Invalid session color')
    if ((this.values.get(id) ?? null) === color) return
    const next = new Map(this.values)
    if (color === null) next.delete(id)
    else next.set(id, color)
    mkdirSync(path.dirname(this.file), { recursive: true })
    const contents = JSON.stringify(Object.fromEntries(next))
    if (Buffer.byteLength(contents) > 512 * 1024 && color !== null) throw new Error('Session color limit reached')
    writeFileSync(this.file + '.tmp', contents, { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.values = next
    this.onChange?.(id, color)
  }
}
