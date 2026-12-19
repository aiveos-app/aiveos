import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ProviderId, SessionFavorite, SessionFavoriteInput } from '@aiveos/protocol'

const PROVIDERS = new Set<ProviderId>(['codex', 'claude', 'opencode', 'antigravity'])
const MAX_FAVORITES = 500
const MAX_BYTES = 512 * 1024

function sanitizeFavorite(id: string, raw: unknown, fallbackTime: number): SessionFavorite | null {
  if (typeof id !== 'string' || !id || id.length > 256) return null
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.provider !== 'string' || !PROVIDERS.has(r.provider as ProviderId)) return null
  const title = typeof r.title === 'string' ? r.title.slice(0, 500) : ''
  const cwd = typeof r.cwd === 'string' && r.cwd.length <= 2048 ? r.cwd : undefined
  const model = typeof r.model === 'string' && r.model.length <= 256 ? r.model : undefined
  const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : fallbackTime
  const updatedAt = typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : fallbackTime
  const favoritedAt = typeof r.favoritedAt === 'number' && Number.isFinite(r.favoritedAt) ? r.favoritedAt : fallbackTime
  return {
    id,
    provider: r.provider as ProviderId,
    title,
    ...(cwd ? { cwd } : {}),
    ...(model ? { model } : {}),
    createdAt,
    updatedAt,
    favoritedAt,
  }
}

export class SessionFavorites {
  private file: string
  private values = new Map<string, SessionFavorite>()
  private readable = true
  onChange?: (id: string, favorite: SessionFavorite | null) => void

  constructor(directory: string) {
    this.file = path.join(directory, 'session-favorites.json')
    try {
      const saved: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      const now = Date.now()
      if (Array.isArray(saved)) {
        for (const item of saved) {
          if (!item || typeof item !== 'object') continue
          const id = (item as Record<string, unknown>).id
          if (typeof id !== 'string') continue
          const entry = sanitizeFavorite(id, item, now)
          if (entry) this.values.set(id, entry)
        }
      } else if (saved && typeof saved === 'object') {
        for (const [id, item] of Object.entries(saved as Record<string, unknown>)) {
          const entry = sanitizeFavorite(id, item, now)
          if (entry) this.values.set(id, entry)
        }
      }
    } catch (err) {
      // A damaged preferences file must not prevent the Runner from starting or be overwritten.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.readable = false
    }
  }

  snapshot(): SessionFavorite[] {
    return [...this.values.values()].sort((a, b) => b.favoritedAt - a.favoritedAt)
  }

  private persist(next: Map<string, SessionFavorite>, growing: boolean): void {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const list = [...next.values()].sort((a, b) => b.favoritedAt - a.favoritedAt)
    const contents = JSON.stringify(list)
    if (growing && (list.length > MAX_FAVORITES || Buffer.byteLength(contents) > MAX_BYTES)) {
      throw new Error('Session favorites limit reached')
    }
    writeFileSync(this.file + '.tmp', contents, { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.values = next
  }

  set(id: string, input: SessionFavoriteInput | null): SessionFavorite | null {
    if (!this.readable) throw new Error('Session favorites unavailable')
    if (typeof id !== 'string' || !id || id.length > 256) throw new Error('Invalid session favorite id')
    if (input === null) {
      if (!this.values.has(id)) return null
      const next = new Map(this.values)
      next.delete(id)
      this.persist(next, false)
      this.onChange?.(id, null)
      return null
    }
    const existing = this.values.get(id)
    const entry = sanitizeFavorite(id, { ...input, favoritedAt: existing?.favoritedAt ?? Date.now() }, Date.now())
    if (!entry) throw new Error('Invalid session favorite')
    const next = new Map(this.values)
    next.set(id, entry)
    this.persist(next, !existing)
    this.onChange?.(id, entry)
    return entry
  }

  updateTitle(id: string, title: string): void {
    if (!this.readable) return
    const existing = this.values.get(id)
    if (!existing) return
    const trimmed = title.slice(0, 500)
    if (existing.title === trimmed) return
    const updated: SessionFavorite = { ...existing, title: trimmed, updatedAt: Date.now() }
    const next = new Map(this.values)
    next.set(id, updated)
    this.persist(next, false)
    this.onChange?.(id, updated)
  }
}
