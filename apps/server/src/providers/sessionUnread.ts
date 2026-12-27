import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const MAX_UNREAD = 2000
const MAX_BYTES = 512 * 1024

export class SessionUnread {
  private file: string
  /** Preserves insertion order; oldest entries sit at the front when trimming. */
  private values = new Set<string>()
  private readable = true
  onChange?: (id: string, unread: boolean) => void
  onSnapshot?: (ids: string[]) => void

  constructor(directory: string) {
    this.file = path.join(directory, 'session-unread.json')
    try {
      const saved: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      if (Array.isArray(saved)) {
        for (const item of saved) {
          if (typeof item === 'string' && item && item.length <= 256) {
            this.values.add(item)
          }
        }
      }
    } catch (err) {
      // A damaged preferences file must not prevent the Runner from starting or be overwritten.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.readable = false
    }
  }

  snapshot(): string[] {
    return [...this.values]
  }

  has(id: string): boolean {
    return this.values.has(id)
  }

  private persist(next: Set<string>): void {
    while (next.size > MAX_UNREAD) {
      const oldest = next.values().next().value
      if (oldest === undefined) break
      next.delete(oldest)
    }
    let list = [...next]
    let contents = JSON.stringify(list)
    while (Buffer.byteLength(contents) > MAX_BYTES && list.length > 0) {
      list = list.slice(Math.max(1, Math.floor(list.length / 4)))
      contents = JSON.stringify(list)
    }
    mkdirSync(path.dirname(this.file), { recursive: true })
    writeFileSync(`${this.file}.tmp`, contents, { mode: 0o600 })
    renameSync(`${this.file}.tmp`, this.file)
    this.values = new Set(list)
  }

  set(id: string, unread: boolean): boolean {
    if (!this.readable) return false
    if (typeof id !== 'string' || !id || id.length > 256) return false
    if (unread) {
      if (this.values.has(id)) return false
      const next = new Set(this.values)
      next.add(id)
      this.persist(next)
      this.onChange?.(id, true)
      return true
    }
    if (!this.values.has(id)) return false
    const next = new Set(this.values)
    next.delete(id)
    this.persist(next)
    this.onChange?.(id, false)
    return true
  }

  clearAll(ids?: string[]): string[] {
    if (!this.readable) return this.snapshot()
    if (this.values.size === 0) return []
    const next = new Set(this.values)
    let changed = false
    if (Array.isArray(ids)) {
      for (const id of ids) {
        if (typeof id === 'string' && next.delete(id)) changed = true
      }
    } else {
      next.clear()
      changed = true
    }
    if (!changed) return this.snapshot()
    this.persist(next)
    const snap = this.snapshot()
    this.onSnapshot?.(snap)
    return snap
  }
}
