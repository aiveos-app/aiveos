import type { ModelInfo } from '@aiveos/protocol'
import type { AgentProvider } from './types.js'

export const MODEL_TTL_MS = 2 * 60 * 60_000
type Source = Pick<AgentProvider, 'id' | 'listModels' | 'modelsUpdatedAt'>
type Catalogue = { data: ModelInfo[]; cacheTtlMs: number; stale?: boolean }
interface Entry {
  data: ModelInfo[]
  expires: number
  pending?: Promise<Catalogue>
  inspections: Map<string, Promise<void>>
}

// A Runner can serve several browsers. Health checks and all pickers share
// one discovery per provider instance, independent of the short probe TTL.
const entries = new WeakMap<Source, Entry>()

export function clearProviderModels(provider: Source) {
  entries.delete(provider)
}

export function hasProviderModels(provider: Source) {
  return Boolean(entries.get(provider)?.data.length)
}

function snapshot(entry: Entry): Catalogue {
  return { data: entry.data, cacheTtlMs: Math.max(0, entry.expires - Date.now()) }
}

export async function readProviderModels(provider: Source, model?: string, refresh = false): Promise<Catalogue> {
  const entry: Entry = entries.get(provider) ?? { data: [], expires: 0, inspections: new Map() }
  entries.set(provider, entry)
  if (!entry.pending && (refresh || Date.now() >= entry.expires)) {
    entry.pending = Promise.resolve()
      .then(() => provider.listModels(undefined, refresh))
      .then((data) => {
        if (data.length) {
          entry.inspections.clear()
          entry.data = data
          entry.expires = (provider.modelsUpdatedAt ?? Date.now()) + MODEL_TTL_MS
          return snapshot(entry)
        }
        return { ...snapshot(entry), stale: entry.data.length > 0 }
      })
      .catch((error) => {
        if (!entry.data.length) throw error
        return { ...snapshot(entry), stale: true }
      })
      .finally(() => {
        entry.pending = undefined
      })
  }
  const result = entry.pending ? await entry.pending : snapshot(entry)
  if (entries.get(provider) !== entry) throw new Error('Agent configuration changed')
  if (!model || result.stale || provider.id !== 'antigravity') return result
  const target = entry.data.find((item) => item.id === model)
  if (!target || target.efforts !== undefined) return result

  // AGY may discover effort levels only when the model is first selected.
  // A detail lookup cannot renew or replace the rest of the catalogue.
  let pending = entry.inspections.get(model)
  if (!pending) {
    pending = provider
      .listModels(model)
      .then((models) => {
        const inspected = models.find((item) => item.id === model && item.efforts !== undefined)
        if (inspected && entry.inspections.get(model) === pending)
          entry.data = entry.data.map((item) => (item === target ? inspected : item))
      })
      .finally(() => {
        if (entry.inspections.get(model) === pending) entry.inspections.delete(model)
      })
    entry.inspections.set(model, pending)
  }
  try {
    await pending
  } catch {
    if (entries.get(provider) === entry) return { ...snapshot(entry), stale: true }
  }
  if (entries.get(provider) !== entry) throw new Error('Agent configuration changed')
  return snapshot(entry)
}
