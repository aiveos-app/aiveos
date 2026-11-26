import type { Settings } from '@anthropic-ai/claude-agent-sdk'
import { AgentProfileError, type StoredAgentProfile } from './profiles.js'
import { codexNativeModelProvider } from './codexNativeProvider.js'

export type AgentConnection = () => StoredAgentProfile | undefined

/** Stable provider id used for models supplied by a managed OpenCode profile. */
export const OPENCODE_PROFILE_PROVIDER = 'aiveos'

/** Profile fields historically stored a bare model id; accept API composite ids too. */
export function opencodeProfileModelId(value?: string): string | undefined {
  if (!value) return undefined
  const prefix = `${OPENCODE_PROFILE_PROVIDER}/`
  return value.startsWith(prefix) ? value.slice(prefix.length) : value
}

export function opencodeProfileModelRef(value?: string): string | undefined {
  const model = opencodeProfileModelId(value)
  return model ? `${OPENCODE_PROFILE_PROVIDER}/${model}` : undefined
}

/** Overrides are scoped to the runner's children; native login/MCP files stay intact. */
export function codexProfileLaunch(
  profile?: StoredAgentProfile,
  modelProvider?: string,
): { args: string[]; env: NodeJS.ProcessEnv } {
  if (!profile) return { args: [], env: {} }
  const values: Record<string, string | boolean> = {}
  const args: string[] = []
  const env: NodeJS.ProcessEnv = {}
  if (profile.baseUrl || profile.apiKey) {
    // Codex 0.166 rejects cross-provider resumes before applying RPC overrides.
    // Change the endpoint/credentials without changing the native provider key.
    const provider = modelProvider ?? codexNativeModelProvider()
    values.model_provider = provider
    const definition: Record<string, string | boolean> = {
      name: profile.name,
      base_url: profile.baseUrl || 'https://api.openai.com/v1',
      wire_api: 'responses',
      requires_openai_auth: false,
    }
    if (profile.apiKey) {
      definition.env_key = 'AIVEOS_CODEX_API_KEY'
      env.AIVEOS_CODEX_API_KEY = profile.apiKey
    }
    // Codex splits dotted -c paths literally, including quotes. An inline
    // TOML table preserves the exact provider key, including dots and casing.
    const fields = Object.entries(definition)
      .map(([key, value]) => `${key} = ${JSON.stringify(value)}`)
      .join(', ')
    args.push('-c', `model_providers={ ${JSON.stringify(provider)} = { ${fields} } }`)
  }
  if (profile.model) values.model = profile.model
  args.push(...Object.entries(values).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]))
  return { args, env }
}

/** --settings has priority over user settings without replacing the SDK environment. */
export function claudeProfileOptions(profile?: StoredAgentProfile): { settings?: Settings; model?: string } {
  if (!profile) return {}
  const env: Record<string, string> = {}
  if (profile.baseUrl) env.ANTHROPIC_BASE_URL = profile.baseUrl
  if (profile.apiKey) {
    env.ANTHROPIC_AUTH_TOKEN = profile.apiKey
    // Prevent a key in user settings from competing with the selected bearer token.
    env.ANTHROPIC_API_KEY = ''
  }
  if (profile.model) env.ANTHROPIC_MODEL = profile.model
  return { settings: { env }, ...(profile.model ? { model: profile.model } : {}) }
}

/** OpenCode accepts the v1 provider shape and migrates it to its native schema. */
export function opencodeProfileEnv(profile?: StoredAgentProfile, nativeContent?: string): NodeJS.ProcessEnv {
  if (!profile) return {}
  let native: { provider?: Record<string, unknown>; [key: string]: unknown } = {}
  if (nativeContent) {
    try {
      native = JSON.parse(nativeContent) as typeof native
      if (!native || typeof native !== 'object' || Array.isArray(native)) throw new Error('object required')
    } catch {
      throw new AgentProfileError('agent_profile_opencode_config_invalid')
    }
  }
  const model = opencodeProfileModelId(profile.model)
  const content = {
    ...native,
    provider: {
      ...native.provider,
      aiveos: {
        name: profile.name,
        npm: '@ai-sdk/openai-compatible',
        options: { baseURL: profile.baseUrl, apiKey: profile.apiKey },
        ...(model ? { models: { [model]: { name: model } } } : {}),
      },
    },
    ...(model ? { model: `${OPENCODE_PROFILE_PROVIDER}/${model}` } : {}),
  }
  return { OPENCODE_CONFIG_CONTENT: JSON.stringify(content) }
}
