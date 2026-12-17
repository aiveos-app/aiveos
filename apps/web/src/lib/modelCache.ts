import type { ModelInfo } from '@aiveos/protocol'
import { getRunnerApi } from './api'
import { workbenchNamespace } from './runtime'

const prefix = 'aiveos.models.v1.'
const freshFor = 2 * 60 * 60_000
type Entry = {
  models: ModelInfo[]
  expires: number
  pending?: Promise<ModelInfo[]>
  forced?: boolean
  inspections: Map<string, Promise<void>>
}
type Listener = (models: ModelInfo[], loading: boolean, error?: unknown) => void
type Observer = (entry?: Entry, error?: unknown) => void
const observers = new Map<string, Set<Observer>>()
const entries = new Map<string, Entry>()
const keyFor = (runner: string, provider: string) => prefix + JSON.stringify([workbenchNamespace(), runner, provider])

function entryFor(key: string) {
  const existing = entries.get(key)
  if (existing) return existing
  const entry: Entry = { models: [], expires: 0, inspections: new Map() }
  try {
    const { data, expires } = JSON.parse(sessionStorage.getItem(key) ?? '{}')
    if (
      Array.isArray(data) &&
      data.length &&
      data.every(
        (m) =>
          typeof m?.id === 'string' &&
          typeof m.displayName === 'string' &&
          (m.defaultEffort === undefined || typeof m.defaultEffort === 'string') &&
          (m.efforts === undefined ||
            (Array.isArray(m.efforts) && m.efforts.every((e: unknown) => typeof e === 'string'))),
      )
    ) {
      entry.models = data
      if (Number.isFinite(expires) && expires <= Date.now() + freshFor) entry.expires = expires
    }
  } catch {
    // Storage may be disabled or contain an incomplete snapshot.
  }
  entries.set(key, entry)
  return entry
}

export function cachedModels(runner: string, provider: string) {
  return entryFor(keyFor(runner, provider)).models
}

function save(key: string, entry: Entry) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ data: entry.models, expires: entry.expires }))
  } catch {
    // The in-memory cache still works.
  }
}

function notify(key: string, entry?: Entry, error?: unknown) {
  for (const observer of observers.get(key) ?? []) observer(entry, error)
}

export function readModels(
  runner: string,
  provider: string,
  load?: () => Promise<{ data: ModelInfo[]; cacheTtlMs?: number; stale?: boolean }>,
  force = false,
): Promise<ModelInfo[]> {
  const key = keyFor(runner, provider)
  const entry = entryFor(key)
  if (entry.pending) {
    if (!force || entry.forced) return entry.pending
    // An ordinary read may have hit the Runner cache. A manual pull must
    // reach the agent even when it was clicked during that read.
    const refresh = () => (entries.get(key) === entry ? readModels(runner, provider, load, true) : [])
    return entry.pending.then(refresh, refresh)
  }
  if (!force && Date.now() < entry.expires) return Promise.resolve(entry.models)
  entry.forced = force
  entry.pending = (load ? load() : getRunnerApi(runner).models(provider, undefined, force))
    .then(({ data, cacheTtlMs, stale }) => {
      if (entries.get(key) !== entry) return []
      if (data.length && (!stale || !entry.models.length)) {
        entry.inspections.clear()
        entry.models = data
        // Reusing another browser's Runner result must not extend its lifetime.
        entry.expires = Date.now() + Math.min(freshFor, cacheTtlMs ?? (stale ? 0 : freshFor))
        save(key, entry)
      }
      if (force && (stale || !data.length)) throw new Error('Model refresh failed')
      notify(key, entry)
      return entry.models
    })
    .catch((error) => {
      if (entries.get(key) === entry) notify(key, entry, error)
      throw error
    })
    .finally(() => {
      entry.pending = undefined
    })
  return entry.pending
}

export function refreshModels(runner: string, provider: string) {
  return readModels(runner, provider, undefined, true)
}

// Show the last usable result during refresh. All open pickers receive
// manual updates and reload after a change to the active configuration.
export function watchModels(runner: string, provider: string, listener: Listener) {
  const key = keyFor(runner, provider)
  const observe: Observer = (entry, error) => {
    if (entry) return listener(entry.models, false, error)
    const models = cachedModels(runner, provider)
    listener(models, !models.length)
    void readModels(runner, provider).catch(() => undefined)
  }
  const group = observers.get(key) ?? new Set<Observer>()
  observers.set(key, group)
  group.add(observe)
  observe()
  return () => {
    group.delete(observe)
    if (!group.size) observers.delete(key)
  }
}

export async function inspectModelEfforts(runner: string, model: string) {
  const key = keyFor(runner, 'antigravity')
  const entry = entryFor(key)
  if (entry.pending) await entry.pending
  const target = entry.models.find((item) => item.id === model)
  if (entries.get(key) !== entry || !target || target.efforts !== undefined) return
  const existing = entry.inspections.get(model)
  if (existing) return existing
  const pending = getRunnerApi(runner)
    .models('antigravity', model)
    .then(({ data }) => {
      const inspected = data.find((item) => item.id === model && item.efforts !== undefined)
      if (!inspected || entries.get(key) !== entry || entry.inspections.get(model) !== pending) return
      entry.models = entry.models.map((item) => (item === target ? inspected : item))
      save(key, entry)
      notify(key, entry)
    })
    .finally(() => {
      if (entry.inspections.get(model) === pending) entry.inspections.delete(model)
    })
  entry.inspections.set(model, pending)
  return pending
}

export function clearModelCache(runner?: string, provider?: string) {
  const matches = (key: string) => {
    if (runner === undefined) return key.startsWith(prefix)
    if (provider !== undefined) return key === keyFor(runner, provider)
    return key.startsWith(`${prefix}${JSON.stringify([workbenchNamespace(), runner]).slice(0, -1)},`)
  }
  const cleared = [...entries.keys()].filter(matches)
  for (const key of cleared) entries.delete(key)
  try {
    for (const key of Object.keys(sessionStorage)) if (matches(key)) sessionStorage.removeItem(key)
  } catch {
    // Storage is optional.
  }
  if (runner !== undefined) for (const key of cleared) notify(key)
}
