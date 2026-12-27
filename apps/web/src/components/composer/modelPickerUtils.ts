import type { ModelInfo, ProviderStatus } from '@aiveos/protocol'

export const EFFORT_LABELS: Record<string, string> = {
  default: '默认',
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
  ultra: '超高',
  persistent: '持续推理',
}

export const effortDisplayName = (value: string) => (value ? (EFFORT_LABELS[value] ?? value) : '自动')

export type ComposerModelCatalog = {
  models: ModelInfo[]
  status?: 'loading' | 'unavailable'
  error?: string
}

export type ComposerModelGroup = Pick<ProviderStatus, 'id' | 'displayName' | 'available' | 'authenticated' | 'detail'> &
  ComposerModelCatalog

export type ModelPickerPanel = 'model' | 'effort' | 'quota'

export interface ModelChoice {
  key: string
  agent: ComposerModelGroup
  model: string
  name: string
}

export type Preferences = { recent: string[]; favorites: string[] }

export const EMPTY_PREFERENCES: Preferences = { recent: [], favorites: [] }
export const MAX_RECENT_MODELS = 3
export const DEFAULT_MODEL: ModelInfo = { id: '', displayName: '默认模型' }

export const usable = (group: ComposerModelGroup) => group.available && group.authenticated !== false
export const modelKey = (agent: string, model: string) => JSON.stringify([agent, model])

export const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s._/-]/g, '')

export function matches(text: string, query: string) {
  let index = 0
  for (const char of normalize(text)) {
    if (char === query[index]) index++
  }
  return index === query.length
}

export function modelDisplayName(model: ModelInfo, models: ModelInfo[]) {
  const name = model.displayName || model.id
  return models.some((other) => other.id !== model.id && (other.displayName || other.id) === name)
    ? `${name} · ${model.id}`
    : name
}

export function readPreferences(key: string, fallback = EMPTY_PREFERENCES): Preferences {
  try {
    const stored = globalThis.localStorage?.getItem(key)
    if (stored) {
      const parsed: Partial<Preferences> | null = JSON.parse(stored)
      return {
        recent: Array.isArray(parsed?.recent) ? parsed.recent.filter((item) => typeof item === 'string') : [],
        favorites: Array.isArray(parsed?.favorites) ? parsed.favorites.filter((item) => typeof item === 'string') : [],
      }
    }
  } catch {
    // The open picker can still keep preferences if browser storage is disabled.
  }
  return fallback
}

export function buildModelSections({
  choices,
  filter,
  search,
  recentAtOpen,
  favorites,
}: {
  choices: ModelChoice[]
  filter?: ComposerModelGroup
  search: string
  recentAtOpen: string[]
  favorites: string[]
}) {
  const matching = choices.filter(
    (choice) =>
      (!filter || choice.agent.id === filter.id) &&
      (!search ||
        matches(`${choice.name} ${choice.agent.displayName}`, search) ||
        matches(`${choice.agent.displayName} ${choice.model} ${choice.name}`, search)),
  )
  const sections: { label: string; choices: ModelChoice[] }[] = []
  if (search || filter) {
    sections.push({ label: search ? '搜索结果' : (filter?.displayName ?? ''), choices: matching })
    return sections
  }
  const remaining = new Map(matching.map((choice) => [choice.key, choice]))
  const recent = recentAtOpen.filter((key) => remaining.has(key))
  for (const [sectionLabel, keys] of [
    ['最近使用', recent],
    ['收藏', favorites],
  ] as const) {
    const rows: ModelChoice[] = []
    for (const key of keys) {
      const choice = remaining.get(key)
      if (choice) rows.push(choice)
      remaining.delete(key)
    }
    if (rows.length) sections.push({ label: sectionLabel, choices: rows })
  }
  const otherChoices = [...remaining.values()]
  sections.push({
    label: sections.length ? '其他模型' : '全部模型',
    choices: [...otherChoices.filter(({ model }) => model), ...otherChoices.filter(({ model }) => !model)],
  })
  return sections
}
