import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser'
import { editTomlValue, renameTomlKey } from './nativeToml.js'

const builtInProviders = new Set(['openai', 'ollama', 'lmstudio', 'amazon-bedrock', 'amazon-bedrock-runtime', 'gcp'])
const table = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

function unusedProviderId(base: string, providers: object): string {
  let id = base
  for (let suffix = 2; Object.hasOwn(providers, id); suffix++) id = `${base}-${suffix}`
  return id
}

export function codexManagedModelProvider(provider: string, providers: object = {}): string {
  return provider !== 'openai' && builtInProviders.has(provider)
    ? unusedProviderId(`aiveos-${provider}`, providers)
    : provider
}

/** Recover configurations written by earlier versions before Codex loads them. */
export function migrateCodexConfig(text: string): string {
  const config = getStaticTOMLValue(parseTOML(text))
  const providers = table(config.model_providers)
  const legacy = table(providers.openai)
  const keys = Object.keys(legacy)
  if (keys.every((key) => key === 'model_catalog_url')) return text
  // The old native editor generated only these fields. Keep the built-in ID
  // and its existing threads by translating the URL to the supported setting.
  if (
    keys.every((key) => ['name', 'base_url', 'wire_api'].includes(key)) &&
    (legacy.name === undefined || typeof legacy.name === 'string') &&
    (legacy.wire_api === undefined || legacy.wire_api === 'responses') &&
    (legacy.base_url === undefined || typeof legacy.base_url === 'string')
  ) {
    for (const key of keys) text = editTomlValue(text, ['model_providers', 'openai', key], undefined)
    text = editTomlValue(text, ['model_providers', 'openai'], undefined)
    if (typeof legacy.base_url === 'string') text = editTomlValue(text, ['openai_base_url'], legacy.base_url)
    return text
  }
  // A hand-written provider may also contain auth, headers, retry settings,
  // etc. Preserve its complete definition under an unreserved name.
  const id = unusedProviderId('openai-custom', providers)
  text = renameTomlKey(text, ['model_providers', 'openai'], id)
  if (!config.model_provider || config.model_provider === 'openai') text = editTomlValue(text, ['model_provider'], id)
  for (const [name, profile] of Object.entries(table(config.profiles))) {
    if (profile && typeof profile === 'object' && 'model_provider' in profile && profile.model_provider === 'openai')
      text = editTomlValue(text, ['profiles', name, 'model_provider'], id)
  }
  return text
}

/** Keep managed credentials under the native provider key that owns existing threads. */
export function codexNativeModelProvider(
  home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  managed = false,
): string {
  let text: string
  try {
    text = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT')
      return managed ? codexManagedModelProvider('openai') : 'openai'
    throw err
  }
  const config = getStaticTOMLValue(parseTOML(text.replace(/^\uFEFF/, '')))
  const provider = typeof config.model_provider === 'string' && config.model_provider ? config.model_provider : 'openai'
  return managed ? codexManagedModelProvider(provider, table(config.model_providers)) : provider
}
