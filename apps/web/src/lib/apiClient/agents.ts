import type {
  AccountQuota,
  AgentGlobalCatalog,
  AgentNetworkProxyId,
  AgentNetworkProxyRequest,
  AgentNetworkProxyStatus,
  AgentProfileId,
  AgentProfileRequest,
  AgentProfilesResponse,
  AgentRuntimeId,
  AgentRuntimeStatus,
  AgentsResponse,
  AntigravityNativeLoginPending,
  AntigravityNativeLoginStatus,
  AntigravityNativeLoginSubmitRequest,
  CodexGlobalDocument,
  CodexHooksChange,
  CodexHooksSettings,
  CodexMcpChange,
  CodexMcpDocument,
  CodexMcpSettings,
  CodexMcpStatus,
  CodexNativeLoginMode,
  CodexNativeLoginPending,
  CodexNativeLoginStatus,
  CodexNativeLoginSubmitRequest,
  CodexPluginChange,
  CodexPlugins,
  GlobalSettingsAgent,
  ModelInfo,
  ProviderStatus,
} from '@aiveos/protocol'
import { qs, type RunnerRequestFn } from './http'

export function createAgentsApi(request: RunnerRequestFn) {
  function globalSettings(agent: GlobalSettingsAgent) {
    const base = '/api/' + agent + '/global'
    const save = <T>(suffix: string, body: unknown, method = 'PUT') =>
      request<T>(base + suffix, { method, body: JSON.stringify(body) })
    return {
      catalog: () => request<AgentGlobalCatalog>(base),
      document: (id: string) => request<CodexGlobalDocument>(base + '/document' + qs({ id })),
      saveDocument: (body: { id: string; text: string; revision: string }) =>
        save<CodexGlobalDocument>('/document', body),
      createSkill: (body: { name: string; text: string }) => save<CodexGlobalDocument>('/skills', body, 'POST'),
      mcp: (project?: string, source?: string) => request<CodexMcpSettings>(base + '/mcp' + qs({ project, source })),
      mcpDocument: (name: string, project?: string, source?: string) =>
        request<CodexMcpDocument>(base + '/mcp-document' + qs({ name, project, source })),
      mcpStatus: (name: string, project?: string, source?: string) =>
        request<CodexMcpStatus>(base + '/mcp-status' + qs({ name, project, source })),
      mcpLogin: (name: string, project?: string) =>
        save<{ authorizationUrl: string; loginId?: string }>('/mcp-login', { name, project }, 'POST'),
      changeMcp: (body: CodexMcpChange) => save<{ ok: boolean }>('/mcp', body),
      plugins: (catalog: boolean) => request<CodexPlugins>(base + '/plugins' + qs({ catalog })),
      changePlugin: (body: CodexPluginChange) => save<{ ok: boolean }>('/plugins', body),
      hooks: () => request<CodexHooksSettings>(base + '/hooks'),
      changeHooks: (body: CodexHooksChange) => save<{ ok: boolean }>('/hooks', body),
    }
  }

  return {
    // ---- agent runtime packs ----
    // Scoped to the current runner on purpose: the pack is installed where the
    // agent actually runs, not on the Hub that happens to serve this page.
    agents: () => request<AgentsResponse>('/api/agents'),
    checkAgent: (id: AgentRuntimeId) =>
      request<{ latest: string | null }>(`/api/agents/${id}/check`, { method: 'POST' }),
    updateAgent: (id: AgentRuntimeId) =>
      request<{ data: AgentRuntimeStatus[] }>(`/api/agents/${id}/update`, { method: 'POST' }),

    // ---- runner-local agent profiles ----
    agentNetworkProxy: (id: AgentNetworkProxyId) => request<AgentNetworkProxyStatus>(`/api/agents/${id}/network-proxy`),
    saveAgentNetworkProxy: (id: AgentNetworkProxyId, body: AgentNetworkProxyRequest) =>
      request<AgentNetworkProxyStatus>(`/api/agents/${id}/network-proxy`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    restartAgent: (id: AgentNetworkProxyId) =>
      request<AgentNetworkProxyStatus>(`/api/agents/${id}/restart`, { method: 'POST' }),
    antigravityNativeLogin: () => request<AntigravityNativeLoginStatus>('/api/agents/antigravity/native-login'),
    startAntigravityNativeLogin: () =>
      request<AntigravityNativeLoginPending>('/api/agents/antigravity/native-login/start', { method: 'POST' }),
    submitAntigravityNativeLogin: (body: AntigravityNativeLoginSubmitRequest) =>
      request<AntigravityNativeLoginStatus>('/api/agents/antigravity/native-login/submit', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    cancelAntigravityNativeLogin: (loginId: string) =>
      request<null>('/api/agents/antigravity/native-login/cancel', {
        method: 'POST',
        body: JSON.stringify({ loginId }),
      }),
    logoutAntigravityNativeLogin: () =>
      request<AntigravityNativeLoginStatus>('/api/agents/antigravity/native-login/logout', { method: 'POST' }),
    codexNativeLogin: () => request<CodexNativeLoginStatus>('/api/agents/codex/native-login'),
    startCodexNativeLogin: (mode: CodexNativeLoginMode = 'chatgpt') =>
      request<CodexNativeLoginPending>('/api/agents/codex/native-login/start', {
        method: 'POST',
        body: JSON.stringify({ mode }),
      }),
    submitCodexNativeLogin: (body: CodexNativeLoginSubmitRequest) =>
      request<CodexNativeLoginStatus>('/api/agents/codex/native-login/submit', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    cancelCodexNativeLogin: (loginId: string) =>
      request<null>('/api/agents/codex/native-login/cancel', {
        method: 'POST',
        body: JSON.stringify({ loginId }),
      }),
    logoutCodexNativeLogin: () =>
      request<CodexNativeLoginStatus>('/api/agents/codex/native-login/logout', { method: 'POST' }),
    agentProfiles: () => request<AgentProfilesResponse>('/api/agent-profiles'),
    globalSettings: {
      codex: globalSettings('codex'),
      claude: globalSettings('claude'),
      opencode: globalSettings('opencode'),
      antigravity: globalSettings('antigravity'),
    },
    fetchAgentProfileModels: (
      agent: AgentProfileId,
      id: string,
      draft?: Pick<AgentProfileRequest, 'baseUrl' | 'apiKey'>,
    ) =>
      request<{ data: ModelInfo[] }>(
        `/api/agent-profiles/${agent}/${encodeURIComponent(id)}/models`,
        draft ? { method: 'POST', body: JSON.stringify(draft) } : undefined,
      ),
    fetchUnsavedAgentProfileModels: (agent: AgentProfileId, body: { baseUrl: string; apiKey?: string }) =>
      request<{ data: ModelInfo[] }>(`/api/agent-profiles/${agent}/models`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    createAgentProfile: (agent: AgentProfileId, body: AgentProfileRequest) =>
      request<AgentProfilesResponse>(`/api/agent-profiles/${agent}`, { method: 'POST', body: JSON.stringify(body) }),
    updateAgentProfile: (agent: AgentProfileId, id: string, body: Partial<AgentProfileRequest>) =>
      request<AgentProfilesResponse>(`/api/agent-profiles/${agent}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    activateAgentProfile: (agent: AgentProfileId, id: string) =>
      request<AgentProfilesResponse>(`/api/agent-profiles/${agent}/${encodeURIComponent(id)}/activate`, {
        method: 'POST',
      }),
    deleteAgentProfile: (agent: AgentProfileId, id: string) =>
      request<AgentProfilesResponse>(`/api/agent-profiles/${agent}/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    // ---- providers ----
    providers: (refresh?: 'antigravity', signal?: AbortSignal) =>
      request<{ data: ProviderStatus[]; default: string | null }>(
        refresh ? '/api/providers?refresh=antigravity' : '/api/providers',
        { signal },
      ),
    accountQuota: (provider: string, refresh = false) =>
      request<{ data: AccountQuota | null }>(
        `/api/providers/${encodeURIComponent(provider)}/quota${refresh ? '?refresh=1' : ''}`,
      ),
    models: (provider: string, model?: string, refresh = false) =>
      request<{ data: ModelInfo[]; cacheTtlMs?: number; stale?: boolean }>(
        `/api/providers/${encodeURIComponent(provider)}/models${qs({ model, refresh: refresh ? 1 : undefined })}`,
      ),
  }
}
