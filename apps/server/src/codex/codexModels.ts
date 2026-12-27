/**
 * Model catalogue, gateway model discovery, and default model resolution for
 * `CodexProvider`.
 */
import type { ModelInfo } from '@aiveos/protocol'
import type { NativeAgentConfigStore } from '../agents/nativeConfig.js'
import type { CodexContext } from './codexHelpers.js'

const CODEX_REASONING_MODEL_RE = /^(?:gpt-(?:[5-9]|\d{2,})(?:[.-]|$)|o\d+(?:[.-]|$)|codex(?:[.-]|$))/i
const DEFAULT_CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh']

export function effortFields(value: any): { efforts?: string[]; defaultEffort?: string } {
  const rawList =
    value?.supportedReasoningEfforts ??
    value?.supported_reasoning_efforts ??
    value?.reasoningEfforts ??
    value?.reasoning_efforts ??
    value?.efforts
  const efforts = Array.isArray(rawList)
    ? [
        ...new Set(
          rawList
            .map((e: any) =>
              typeof e === 'string' ? e.trim() : (e?.reasoningEffort ?? e?.reasoning_effort ?? e?.effort ?? '').trim(),
            )
            .filter(Boolean),
        ),
      ]
    : undefined
  const rawDefault =
    value?.defaultReasoningEffort ?? value?.default_reasoning_effort ?? value?.defaultEffort ?? value?.default_effort
  const defaultEffort = typeof rawDefault === 'string' && rawDefault.trim() ? rawDefault.trim() : undefined
  return {
    efforts: efforts?.length ? efforts : undefined,
    defaultEffort,
  }
}

function bareModelId(id: string): string {
  const trimmed = id.trim()
  const slash = trimmed.lastIndexOf('/')
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed
}

function modelVariantSuffix(bareId: string): string | null {
  const match = /^gpt-\d+(?:\.\d+)?-([a-z0-9-]+)$/i.exec(bareId)
  return match ? match[1].toLowerCase() : null
}

function contextWindowField(value: any): { contextWindow?: number } {
  const candidate = value?.contextWindow ?? value?.context_window ?? value?.context_length ?? value?.max_context_length
  return typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0
    ? { contextWindow: candidate }
    : {}
}

export function enrichCodexModel(model: ModelInfo, catalog: ModelInfo[]): ModelInfo {
  if (model.efforts?.length) return model
  const bare = bareModelId(model.id).toLowerCase()
  const exact = catalog.find((item) => item.efforts?.length && bareModelId(item.id).toLowerCase() === bare)
  if (exact) {
    return {
      ...model,
      efforts: exact.efforts,
      defaultEffort: model.defaultEffort ?? exact.defaultEffort,
      ...(model.contextWindow || !exact.contextWindow ? {} : { contextWindow: exact.contextWindow }),
    }
  }
  if (!CODEX_REASONING_MODEL_RE.test(bare)) return model
  const suffix = modelVariantSuffix(bare)
  const sibling = suffix
    ? catalog.find((item) => item.efforts?.length && modelVariantSuffix(bareModelId(item.id)) === suffix)
    : undefined
  const fallback = sibling ?? catalog.find((item) => item.efforts?.length)
  return {
    ...model,
    efforts: fallback?.efforts ?? DEFAULT_CODEX_EFFORTS,
    defaultEffort: model.defaultEffort ?? fallback?.defaultEffort ?? 'medium',
  }
}

export async function gatewayModels({ url, headers }: { url: URL; headers: Headers }): Promise<ModelInfo[]> {
  const base = url.pathname.replace(/\/+$/, '')
  const signal = AbortSignal.timeout(4000)
  for (const suffix of base.endsWith('/v1') ? ['/models'] : ['/models', '/v1/models']) {
    url.pathname = base + suffix
    const response = await fetch(url, { headers, signal, redirect: 'error' })
    if (response.status === 404 || response.status === 405) continue
    if (!response.ok) return []
    const payload = await response.json()
    const rows = Array.isArray(payload) ? payload : (payload?.data ?? payload?.models)
    if (!Array.isArray(rows)) return []
    return rows.flatMap((row): ModelInfo[] => {
      const id = typeof row === 'string' ? row : (row?.id ?? row?.model ?? row?.slug)
      if (
        typeof id !== 'string' ||
        !id.trim() ||
        id.trim() === 'codex-auto-review' ||
        row?.hidden ||
        row?.visibility === 'hide'
      )
        return []
      const parsedEfforts = effortFields(row)
      return [
        {
          id: id.trim(),
          displayName: id.trim(),
          ...(parsedEfforts.efforts ? { efforts: parsedEfforts.efforts } : {}),
          ...(parsedEfforts.defaultEffort ? { defaultEffort: parsedEfforts.defaultEffort } : {}),
          ...contextWindowField(row),
        },
      ]
    })
  }
  return []
}

export async function fetchCodexCatalog(ctx: CodexContext) {
  const models = new Map<string, ModelInfo & { isDefault?: boolean }>()
  const hidden = new Map<string, ModelInfo>()
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page: { data?: any[]; models?: any[]; nextCursor?: string | null } = await ctx.client.request(
      'model/list',
      cursor ? { cursor } : {},
    )
    for (const m of page.data ?? page.models ?? []) {
      const id = m.id ?? m.model ?? m.slug
      if (!id || models.has(id)) continue
      const parsedEfforts = effortFields(m)
      const entry: ModelInfo & { isDefault?: boolean } = {
        id,
        displayName: m.displayName ?? m.name ?? id,
        efforts: parsedEfforts.efforts,
        defaultEffort: parsedEfforts.defaultEffort,
        ...contextWindowField(m),
        ...(m.isDefault ? { isDefault: true } : {}),
      }
      if (m.hidden) {
        if (!hidden.has(id)) hidden.set(id, entry)
        continue
      }
      models.set(id, entry)
    }
    cursor = page.nextCursor ?? undefined
    if (!cursor || seen.has(cursor)) break
    seen.add(cursor)
  } while (cursor)
  return { visible: [...models.values()], all: [...models.values(), ...hidden.values()] }
}

export async function resolveCodexDefaultModel(ctx: CodexContext, cwd: string): Promise<string> {
  const profile = ctx.connection?.()
  if (profile?.model) return profile.model
  if (!ctx.ready()) await ctx.start()
  const configured = await ctx.client.request<{ config?: { model?: unknown } }>('config/read', { cwd })
  if (typeof configured.config?.model === 'string' && configured.config.model) return configured.config.model
  const fallback = (await fetchCodexCatalog(ctx)).visible.find((model) => model.isDefault)?.id
  if (!fallback) throw new Error('The Codex runtime did not report a default model')
  return fallback
}

export interface ModelCacheState {
  lastModels: ModelInfo[]
  lastModelsAt: number
  gatewayContributedModels: boolean
}

export async function fetchCodexModels(
  ctx: CodexContext,
  cache: ModelCacheState,
  refresh: boolean,
): Promise<ModelInfo[]> {
  const hasPreviousCatalog = refresh && cache.lastModels.length > 0
  const profile = ctx.connection?.()
  let source: ReturnType<NativeAgentConfigStore['codexModelSource']> | undefined
  try {
    if (!profile) source = ctx.nativeConfig?.codexModelSource()
  } catch (error) {
    // A missing or unreadable local file must not disable the running app-server's catalog.
    if (hasPreviousCatalog) throw error
  }
  const [catalogResult, extra] = await Promise.all([
    fetchCodexCatalog(ctx),
    source?.gateway ? gatewayModels(source.gateway).catch(() => []) : [],
  ])
  const catalog = catalogResult.visible
  const metadataSource = catalogResult.all
  // Some gateways never implement /models. Their native catalogue can
  // still change, but losing a previously available supplement is a failure.
  if (hasPreviousCatalog && !extra.length && (!catalog.length || (source?.gateway && cache.gatewayContributedModels)))
    return []
  const models: ModelInfo[] = catalog.map(({ isDefault: _, ...model }) => model)
  const known = new Set(models.map((model) => model.id))
  for (const model of extra) {
    if (!known.has(model.id)) models.push(enrichCodexModel(model, metadataSource))
    known.add(model.id)
  }
  cache.gatewayContributedModels = models.length > catalog.length
  // `model/list` is backed by Codex's local catalogue, which can contain
  // models from the native config and other profiles as well. When the
  // active profile has an explicit model list, that list is the authority
  // for the session picker; otherwise keep the catalogue fallback.
  let visible: ModelInfo[]
  if (profile?.models.length) {
    const byId = new Map(models.map((model) => [model.id, model]))
    visible = profile.models.map((id) => byId.get(id) ?? enrichCodexModel({ id, displayName: id }, metadataSource))
  } else {
    visible = models
  }
  const configured = profile?.model ?? source?.model
  let result = visible
  if (configured) {
    const entry =
      visible.find((model) => model.id === configured) ??
      enrichCodexModel({ id: configured, displayName: configured }, metadataSource)
    result = [entry, ...visible.filter((model) => model.id !== configured)]
  }
  if (result.length) {
    cache.lastModels = result
    cache.lastModelsAt = Date.now()
  }
  return result
}
