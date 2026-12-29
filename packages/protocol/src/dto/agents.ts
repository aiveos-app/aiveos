/** Provider status, agent runtimes, profiles, and Codex global configuration DTOs. */
import type { ApprovalPolicy, ProviderId } from '../primitives.js'

// -------------------------------------------------------------- provider

export interface ProviderStatus {
  id: ProviderId
  displayName: string
  available: boolean
  version?: string
  authenticated?: boolean
  conversationSwitch?: boolean
  conversationReceipts?: boolean
  /** Permission choices reported by the agent runtime, when available. */
  permissionModes?: ApprovalPolicy[]
  /** Human-readable reason when `available` is false. */
  detail?: string
}

// ------------------------------------------------------------ agent runtime

export type AgentRuntimeId = 'codex' | 'claude' | 'opencode'
export type AgentProfileId = AgentRuntimeId | 'antigravity'
export type AgentNetworkProxyId = 'codex' | 'antigravity'

export interface AgentNetworkProxyStatus {
  url: string
  hasCredentials: boolean
  noProxy: string
  restartRequired: boolean
  managed: boolean
  available: boolean
}

export interface AgentNetworkProxyRequest {
  /** Omit to keep the saved address and credentials. An empty string clears the address. */
  url?: string
  noProxy: string
}

export interface AgentRuntimeStatus {
  id: AgentRuntimeId
  displayName: string
  /** Version executing right now, or null when nothing usable was found. */
  active: string | null
  source: 'runtime' | 'bundled' | 'missing'
  /** Patch-level range this build supports and installs, e.g. `~0.166.0`. */
  supported: string
  /** Whether `active` falls inside `supported`. */
  satisfied: boolean
  /** Versions already installed as runtime packs. */
  installed: string[]
  /** An install/switch job is in flight. */
  updating: boolean
  /** Last job failure; cleared when a new one starts. */
  error: string | null
}

export interface AgentsResponse {
  data: AgentRuntimeStatus[]
}

// ---------------------------------------------------------- agent profiles

/** A provider profile managed on the runner for one agent CLI. */
export interface AgentProfile {
  id: string
  name: string
  baseUrl: string | null
  model: string | null
  /** Models manually saved for this provider profile. */
  models: string[]
  /** Context window sizes learned from the provider's model catalogue. */
  modelContextWindows?: Record<string, number>
  hasApiKey: boolean
  active: boolean
  updatedAt: number
}

export interface AgentProfilesResponse {
  data: Record<AgentProfileId, AgentProfile[]>
  active: Record<AgentProfileId, string | null>
  /** Attached services keep their own configuration and cannot apply profiles. */
  limitations?: Partial<Record<AgentProfileId, string>>
  native?: Partial<Record<AgentProfileId, NativeAgentProfile>>
}

export interface AntigravityKeyStatus {
  hasApiKey: boolean
  baseUrl: string | null
}

export interface AntigravityConnectionRequest {
  apiKey?: string | null
  baseUrl?: string
}

export interface AntigravityNativeLoginPending {
  loginId: string
  authUrl: string
  expiresAt: number
}

export interface AntigravityNativeLoginStatus {
  available: boolean
  /** Null when agy cannot verify saved credentials. */
  authenticated: boolean | null
  /** Account summary reported by `agy login --status`, when signed in. */
  account: string | null
  /** Active `agy login --no-browser` session waiting for an authorization code. */
  pending: AntigravityNativeLoginPending | null
}

export interface AntigravityNativeLoginSubmitRequest {
  loginId: string
  code: string
}

export type CodexNativeLoginMode = 'chatgpt' | 'chatgptDeviceCode'

export interface CodexNativeLoginPending {
  loginId: string
  mode: CodexNativeLoginMode
  /** Browser OAuth URL (mode === 'chatgpt') or verification URL (mode === 'chatgptDeviceCode'). */
  authUrl: string
  /** One-time code displayed for device code authorization. */
  userCode?: string
  expiresAt: number
}

export interface CodexNativeLoginStatus {
  available: boolean
  /** Null when Codex cannot verify saved credentials. */
  authenticated: boolean | null
  /** Active native auth mode reported by Codex, when signed in. */
  authMode: 'chatgpt' | 'apiKey' | null
  /** Account summary (email / workspace) when signed in via ChatGPT. */
  account: string | null
  /** Subscription plan reported by Codex (e.g. plus, pro, team, enterprise, free). */
  planType: string | null
  /** Active login session waiting for browser callback or device code approval. */
  pending: CodexNativeLoginPending | null
  /** Last asynchronous login failure reported by Codex, if any. */
  lastError?: string | null
}

export interface CodexNativeLoginStartRequest {
  mode?: CodexNativeLoginMode
}

export interface CodexNativeLoginSubmitRequest {
  loginId: string
  callbackUrl: string
}

export interface NativeAgentProvider {
  id: string
  name: string
  baseUrl: string | null
  hasApiKey: boolean
  models: string[]
}

export interface NativeAgentProfile extends AgentProfile {
  sourcePath: string
  exists: boolean
  revision: string
  providerId: string | null
  providers: NativeAgentProvider[]
  modelAliases: Record<string, string>
  keyEditable: boolean
  keySource: string | null
  error?: string
}

export interface AgentProfileRequest {
  name?: string
  baseUrl?: string
  apiKey?: string
  model?: string
  /** Optimistic concurrency token, required when editing native files. */
  revision?: string
  providerId?: string
  modelAliases?: Record<string, string>
  /** Model ids to keep available in the provider/session picker. */
  models?: string[]
  /** Context windows keyed by model id, learned from the provider catalogue. */
  modelContextWindows?: Record<string, number>
}

// --------------------------------------------------- Codex global documents

export type CodexGlobalCategory = 'rules' | 'skills' | 'memory' | 'hooks'

export interface CodexGlobalEntry {
  id: string
  category: CodexGlobalCategory
  title: string
  path: string
  relativePath: string
  source: string
  exists: boolean
  bytes: number
  updatedAt: number
}

export type GlobalSettingsAgent = AgentProfileId

export interface AgentGlobalCatalog {
  configDir?: string
  codexHome?: string
  entries: CodexGlobalEntry[]
  warnings: string[]
  memoryEnabled: boolean | null
}

export interface CodexGlobalCatalog extends AgentGlobalCatalog {
  codexHome: string
}

export interface CodexGlobalDocument {
  entry: CodexGlobalEntry
  text: string
  revision: string
  truncated: boolean
  editable: boolean
  /** Files belonging to the selected skill, including its SKILL.md. */
  files: CodexGlobalEntry[]
}

export interface CodexMcpSettings {
  revision: string
  projects?: string[]
  project?: string
  sources?: string[]
  source?: string
  servers: {
    name: string
    transport: 'stdio' | 'http' | 'sse' | 'ws' | null
    enabled: boolean
    editable: boolean
  }[]
}

export interface CodexMcpDocument {
  text: string
  revision: string
}

export type CodexMcpChange = { name: string; revision: string; project?: string; source?: string } & (
  | { action: 'save'; text: string; create: boolean }
  | { action: 'remove' }
  | { action: 'toggle'; enabled: boolean }
)

export interface CodexMcpStatus {
  connected: boolean
  auth: 'unknown' | 'unsupported' | 'notLoggedIn' | 'bearerToken' | 'oAuth'
  tools: string[]
}

export interface CodexPlugins {
  plugins: {
    id: string
    name: string
    marketplace: string
    description?: string
    version?: string
    installed: boolean
    enabled: boolean
    available: boolean
    removable?: boolean
  }[]
  loadErrors: number
  configurations?: { path: string; text: string; revision: string }[]
}

export type CodexPluginChange =
  | { action: 'install' | 'uninstall'; id: string }
  | { action: 'toggle'; id: string; enabled: boolean }
  | { action: 'addMarketplace'; source: string }
  | { action: 'installFromSource'; source: string }
  | { action: 'saveConfig'; path: string; text: string; revision: string }

export interface CodexHook {
  key: string
  hash: string
  event: string
  source: string
  path: string
  command: string
  matcher: string | null
  group?: string
  enabled: boolean
  managed: boolean
  trust: 'managed' | 'untrusted' | 'trusted' | 'modified' | null
}

export interface CodexHooksSettings {
  enabled: boolean
  revision: string
  file: CodexGlobalDocument | null
  inline: string
  hooks: CodexHook[]
  warnings: string[]
}

export type CodexHooksChange =
  | { action: 'toggle'; enabled: boolean; revision: string }
  | { action: 'saveFile' | 'saveInline'; text: string; revision: string }
  | { action: 'trust'; key: string; hash: string }
  | { action: 'toggleHook'; key: string; hash: string; enabled: boolean }
