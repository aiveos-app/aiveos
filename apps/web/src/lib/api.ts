import { discoveryRead, runnerRead } from './runnerReads'
import type {
  AgentsResponse,
  AgentNetworkProxyId,
  AgentNetworkProxyRequest,
  AgentNetworkProxyStatus,
  AgentProfileRequest,
  AgentProfileId,
  AgentProfilesResponse,
  AgentRuntimeId,
  AgentRuntimeStatus,
  AntigravityNativeLoginPending,
  AntigravityNativeLoginStatus,
  AntigravityNativeLoginSubmitRequest,
  AuthSessionsResponse,
  BindBotTargetRequest,
  BotAttentionItem,
  BotAuditEntry,
  BotGrantSummary,
  BotPeerSessionItem,
  BotSessionRecord,
  BotSummary,
  BotTargetBinding,
  CreateBotChatRequest,
  CreateBotChatResponse,
  CreateBotRequest,
  CreateBotResponse,
  CreateSessionOptions,
  IssueBotGrantResponse,
  ListBotsResponse,
  RotateBotTokenResponse,
  UpdateBotRequest,
  UpsertBotGrantRequest,
  AgentGlobalCatalog,
  CodexGlobalDocument,
  CodexHooksChange,
  CodexHooksSettings,
  CodexMcpChange,
  CodexMcpDocument,
  CodexMcpSettings,
  CodexMcpStatus,
  CodexPluginChange,
  CodexPlugins,
  FileContent,
  FileEntry,
  FileFindResponse,
  FileSearchResponse,
  FileUploadCapabilities,
  FileUploadConflict,
  FileUploadPolicy,
  FileUploadRequest,
  FileUploadSource,
  FileUploadStatus,
  GitBranchesResponse,
  GitCommitResult,
  GitStatusResponse,
  GitWorktree,
  GitWorktreesResponse,
  GlobalSettingsAgent,
  HealthResponse,
  LoginResponse,
  MediaTicketResponse,
  MeResponse,
  AccountQuota,
  ModelInfo,
  PairingCodeResponse,
  PreviewPortsResponse,
  Project,
  ProjectName,
  ProviderStatus,
  PushTokenRequest,
  QrLoginChallengeResponse,
  QrLoginPollResponse,
  RenameRunnerRequest,
  SetRunnerWorkbenchRequest,
  RunnerTokenResponse,
  SessionSummary,
  Transcript,
  UpdateJob,
  UpdateChannel,
  UpdateSelection,
  UpdateStatus,
} from '@aiveos/protocol'
import { runnerId, runnerPath, type RunnerInfo } from './runner'
import { useRunnerId } from './runnerScope'
import { mediaUrl, runnerWorkbenchSignal, workbenchRuntime } from './runtime'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

type RequestOptions = { hub?: boolean; management?: boolean }

export function requestRunnerHttp(scope: string, path: string, init: RequestInit = {}) {
  return fetch(runnerPath(path, scope), {
    // The session lives in an httpOnly cookie.
    credentials: 'include',
    headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  })
}

async function requestForRunner<T>(
  scope: string,
  path: string,
  init: RequestInit = {},
  options: RequestOptions = {},
): Promise<T> {
  // Scoped mobile navigation reloads the page. Bound Hub boot reads as well
  // as Runner discovery, without sharing the Runner's congestion/backoff.
  if (
    (!init.method || init.method === 'GET') &&
    ['/api/auth/mode', '/api/auth/me', '/api/hub', '/api/runners'].includes(path)
  ) {
    return discoveryRead(init.signal, (signal) => performRequest<T>(scope, path, { ...init, signal }, options), 'Hub')
  }
  if (
    scope &&
    !options.management &&
    !options.hub &&
    (!init.method || init.method === 'GET') &&
    (path === '/api/providers' || path === '/api/projects' || path.split('?')[0] === '/api/sessions')
  )
    return runnerRead(scope, init.signal, (signal) => performRequest<T>(scope, path, { ...init, signal }, options))
  return performRequest<T>(scope, path, init, options)
}

async function performRequest<T>(
  scope: string,
  path: string,
  init: RequestInit = {},
  options: RequestOptions = {},
): Promise<T> {
  // Hub-level endpoints: auth, mode detection and runner management. Everything
  // else belongs to the runner bound to this client. `hub: true` forces
  // the Hub even from a runner page (used for the separate Hub update row).
  const hubLevel =
    options.hub ||
    path.startsWith('/api/auth/') ||
    path === '/api/hub' ||
    path === '/api/runners' ||
    path.startsWith('/api/runners/')
  const availability = hubLevel || options.management ? undefined : runnerWorkbenchSignal(scope)
  availability?.throwIfAborted()
  if (availability) {
    init = { ...init, signal: init.signal ? AbortSignal.any([init.signal, availability]) : availability }
  }
  const transport = workbenchRuntime().transport
  const res =
    transport && (transport.handlesAllRequests || (scope && !hubLevel))
      ? await transport.request(hubLevel ? '' : scope, path, init, options.management)
      : await requestRunnerHttp(hubLevel ? '' : scope, path, init)

  if (res.status === 401) {
    throw new ApiError('unauthorized', 401, 'unauthorized')
  }

  const text = await res.text()
  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
  }

  if (!res.ok) {
    const details = body && typeof body === 'object' ? (body as Record<string, unknown>) : undefined
    const error = typeof details?.error === 'string' ? details.error : undefined
    const code = typeof details?.code === 'string' ? details.code : error
    const message = typeof details?.message === 'string' ? details.message : (error ?? code ?? `HTTP ${res.status}`)
    throw new ApiError(message, res.status, code)
  }
  return body as T
}

export function requestHub<T>(path: string, init?: RequestInit) {
  return requestForRunner<T>('', path, init, { hub: true })
}

const qs = (params: Record<string, string | number | boolean | undefined>) => {
  const search = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') search.set(k, String(v))
  }
  const s = search.toString()
  return s ? `?${s}` : ''
}

function createRunnerApi(scope: string) {
  const request = <T>(path: string, init?: RequestInit, options?: RequestOptions) =>
    requestForRunner<T>(scope, path, init, options)
  function fileDownloadTarget(path: string) {
    const endpoint = `/api/files/download${qs({ path })}`
    const href = mediaUrl(scope, endpoint)
    return { href, native: href === runnerPath(endpoint, scope) }
  }

  const sessionRequest = async <T>(id: string, suffix = '', init?: RequestInit) => {
    if (!id || id === '.' || id === '..') throw new ApiError('session not found', 404)
    return request<T>(`/api/sessions/${encodeURIComponent(id)}${suffix}`, init)
  }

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
    // Relative URLs let media and download requests carry the session cookie.
    imageUrl: (token: string) => mediaUrl(scope, `/api/images/${encodeURIComponent(token)}`),
    fileDownloadUrl: (path: string) => fileDownloadTarget(path).href,
    fileDownloadTarget,
    fileVideoUrl: (path: string, revision?: number) => mediaUrl(scope, `/api/files/video${qs({ path, v: revision })}`),
    hubMode: () => request<{ mode: 'hub' }>('/api/hub'),
    runners: (signal?: AbortSignal) => request<{ default: string; data: RunnerInfo[] }>('/api/runners', { signal }),
    createRunner: (name: string) =>
      request<RunnerTokenResponse>('/api/runners', { method: 'POST', body: JSON.stringify({ name }) }),
    renameRunner: (id: string, name: string) =>
      request<Pick<RunnerInfo, 'id' | 'name'>>(`/api/runners/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name } satisfies RenameRunnerRequest),
      }),
    setRunnerWorkbenchEnabled: (id: string, workbenchEnabled: boolean) =>
      request<SetRunnerWorkbenchRequest>(`/api/runners/${encodeURIComponent(id)}/workbench`, {
        method: 'PATCH',
        body: JSON.stringify({ workbenchEnabled } satisfies SetRunnerWorkbenchRequest),
      }),
    refreshRunnerToken: (id: string) =>
      request<RunnerTokenResponse>(`/api/runners/${encodeURIComponent(id)}/token`, { method: 'POST' }),
    deleteRunner: (id: string) => request<{ ok: true }>(`/api/runners/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    // ---- auth ----
    authMode: () => request<{ authDisabled: boolean }>('/api/auth/mode'),
    login: (pin: string) =>
      request<LoginResponse>('/api/auth/login', { method: 'POST', body: JSON.stringify({ pin }) }),
    logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
    logoutAll: () => request<{ ok: true }>('/api/auth/logout-all', { method: 'POST' }),
    mediaTicket: () => request<MediaTicketResponse>('/api/auth/media-ticket', { method: 'POST' }, { hub: true }),
    createPairingCode: () => request<PairingCodeResponse>('/api/auth/pairing-code', { method: 'POST' }, { hub: true }),
    createQrLogin: () => request<QrLoginChallengeResponse>('/api/auth/qr-login', { method: 'POST' }, { hub: true }),
    pollQrLogin: (id: string, secret: string) =>
      request<QrLoginPollResponse>(
        '/api/auth/qr-login/poll',
        { method: 'POST', body: JSON.stringify({ id, secret }) },
        { hub: true },
      ),
    approveQrLogin: (id: string) =>
      request<{ ok: true }>(
        '/api/auth/qr-login/approve',
        { method: 'POST', body: JSON.stringify({ id }) },
        { hub: true },
      ),
    registerPushToken: (body: PushTokenRequest) =>
      request<{ ok: true }>('/api/devices/push-token', { method: 'POST', body: JSON.stringify(body) }, { hub: true }),
    unregisterPushToken: (token: string) =>
      request<{ ok: true }>(
        '/api/devices/push-token',
        { method: 'DELETE', body: JSON.stringify({ token }) },
        { hub: true },
      ),
    authSessions: () => request<AuthSessionsResponse>('/api/auth/sessions', undefined, { hub: true }),
    revokeAuthSession: (id: string) =>
      request<{ ok: true; self?: boolean }>(
        `/api/auth/sessions/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
        { hub: true },
      ),
    me: () => request<MeResponse>('/api/auth/me', undefined, { hub: true }),

    // ---- features ----
    features: () =>
      request<{ terminal: boolean; terminalReason: string | null; terminalShells?: string[] }>('/api/features'),

    // ---- health & build ----
    // Unauthenticated on the server side, and deliberately called on every visit to
    // Settings rather than cached: its whole point is to report what the process
    // loaded *right now*, and a cached answer would keep saying "old" after a restart.
    health: () => request<HealthResponse>('/api/health'),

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

    // ---- app update ----
    // Scoped by default: on the Hub root this is the Hub, under /r/<id>/ it is the
    // runner. The `hub*` variants are for showing the Hub row from a runner page.
    systemUpdate: (channel?: UpdateChannel, signal?: AbortSignal, management = false) =>
      request<UpdateStatus>(`/api/system/update${qs({ channel })}`, { signal }, { management }),
    checkSystemUpdate: (channel?: UpdateChannel) =>
      request<UpdateStatus>(`/api/system/update/check${qs({ channel })}`, { method: 'POST' }, { management: true }),
    startSystemUpdate: (selection: UpdateSelection) =>
      request<{ job: UpdateJob }>(
        '/api/system/update',
        { method: 'POST', body: JSON.stringify(selection) },
        { management: true },
      ),
    hubSystemUpdate: (channel?: UpdateChannel) =>
      request<UpdateStatus>(`/api/system/update${qs({ channel })}`, {}, { hub: true }),
    hubCheckSystemUpdate: (channel?: UpdateChannel) =>
      request<UpdateStatus>(`/api/system/update/check${qs({ channel })}`, { method: 'POST' }, { hub: true }),
    hubStartSystemUpdate: (selection: UpdateSelection) =>
      request<{ job: UpdateJob }>(
        '/api/system/update',
        { method: 'POST', body: JSON.stringify(selection) },
        { hub: true },
      ),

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

    // ---- projects & sessions ----
    projects: () =>
      request<{ data: Project[]; names?: ProjectName[]; defaultCwd?: string; mountedAccess?: boolean }>(
        '/api/projects',
      ),
    renameProject: (path: string, name: string) =>
      request<ProjectName>('/api/projects', { method: 'PATCH', body: JSON.stringify({ path, name }) }),
    sessions: (
      params: { provider?: string; cwd?: string; limit?: number; archived?: boolean; search?: string } = {},
      signal?: AbortSignal,
    ) => request<{ data: SessionSummary[] }>(`/api/sessions${qs(params)}`, { signal }),
    session: (id: string, opts: { limit?: number; cursor?: string; items?: number } = {}) =>
      sessionRequest<Transcript>(id, qs({ limit: opts.limit, cursor: opts.cursor, items: opts.items })),
    createSession: (opts: CreateSessionOptions) =>
      request<SessionSummary>('/api/sessions', { method: 'POST', body: JSON.stringify(opts) }),
    renameSession: (id: string, name: string) =>
      sessionRequest<{ ok: true }>(id, '', {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      }),
    deleteSession: (id: string) => sessionRequest<{ ok: true }>(id, '', { method: 'DELETE' }),
    archiveSession: (id: string, archived = true) =>
      sessionRequest<{ ok: true }>(id, '', {
        method: 'PATCH',
        body: JSON.stringify({ archived }),
      }),
    pinSession: (id: string, pinned: boolean) =>
      sessionRequest<{ ok: true }>(id, '', {
        method: 'PATCH',
        body: JSON.stringify({ pinned }),
      }),
    openSession: (id: string) => sessionRequest<SessionSummary>(id, '/open', { method: 'POST' }),
    forkSession: (id: string) => sessionRequest<SessionSummary>(id, '/fork', { method: 'POST' }),
    forkSessionFromTurn: (id: string, turnId: string) =>
      sessionRequest<SessionSummary>(id, '/fork-turn', { method: 'POST', body: JSON.stringify({ turnId }) }),

    // ---- files ----
    files: (path?: string, hidden = false) =>
      request<{ data: FileEntry[]; path?: string }>(`/api/files${qs({ path, hidden })}`),
    fileLocations: () => request<{ data: string[] }>('/api/files/locations'),
    fileContent: (path: string) => request<FileContent>(`/api/files/content${qs({ path })}`),
    uploadCapabilities: () => request<FileUploadCapabilities>('/api/files/uploads/capabilities'),
    checkUploads: (directory: string, entries: FileUploadSource[]) =>
      request<{ conflicts: FileUploadConflict[] }>('/api/files/uploads/check', {
        method: 'POST',
        body: JSON.stringify({ directory, entries }),
      }),
    startUpload: (body: FileUploadRequest, signal?: AbortSignal) =>
      request<FileUploadStatus>('/api/files/uploads', { method: 'POST', body: JSON.stringify(body), signal }),
    uploadStatus: (id: string, signal?: AbortSignal) =>
      request<FileUploadStatus>('/api/files/uploads/' + id, { signal }),
    completeUpload: (id: string, policy: FileUploadPolicy, signal?: AbortSignal) =>
      request<FileUploadStatus>('/api/files/uploads/' + id + '/complete', {
        method: 'POST',
        body: JSON.stringify({ policy }),
        signal,
      }),
    cancelUpload: (id: string) => request<FileUploadStatus>('/api/files/uploads/' + id, { method: 'DELETE' }),
    openUploadPeer: (sdp: string, signal: AbortSignal) =>
      request<{ sdp: string }>('/api/files/uploads/peer', {
        method: 'POST',
        body: JSON.stringify({ sdp }),
        signal,
      }),
    uploadChunk: (id: string, offset: number, data: Blob, signal: AbortSignal) =>
      request<FileUploadStatus>('/api/files/uploads/' + id + '/chunk' + qs({ offset }), {
        method: 'PUT',
        body: data,
        headers: { 'Content-Type': 'application/octet-stream' },
        signal,
      }),
    uploadChunkJson: (id: string, offset: number, data: string, signal: AbortSignal) =>
      request<FileUploadStatus>('/api/files/uploads/' + id + '/chunk-json' + qs({ offset }), {
        method: 'PUT',
        body: JSON.stringify({ data }),
        signal,
      }),
    createFile: (directory: string, name: string, type: FileEntry['type']) =>
      request<FileEntry>('/api/files', {
        method: 'POST',
        body: JSON.stringify({ path: directory, name, type }),
      }),
    renameFile: (path: string, name: string, type: FileEntry['type'] = 'file') =>
      request<FileEntry>('/api/files', {
        method: 'PATCH',
        body: JSON.stringify({ path, name, type }),
      }),
    moveFile: (path: string, directory: string, type: FileEntry['type']) =>
      request<FileEntry>('/api/files', {
        method: 'PATCH',
        body: JSON.stringify({ path, directory, type }),
      }),
    deleteFile: (path: string, type: FileEntry['type'] = 'file') =>
      request<{ ok: true }>('/api/files', {
        method: 'DELETE',
        body: JSON.stringify({ path, confirmed: true, type }),
      }),
    /**
     * Save a file. `rev` is the digest of the text being replaced; the server
     * answers 409 `file_changed` if the file is no longer that revision, which
     * the editor resolves by re-reading rather than by overwriting.
     */
    saveFile: (path: string, text: string, rev?: string) =>
      request<FileContent>('/api/files/content', {
        method: 'PUT',
        body: JSON.stringify({ path, text, ...(rev ? { rev } : {}) }),
      }),
    fileDiff: (root?: string, path?: string) =>
      request<{ diff: string; repoRoot?: string }>(`/api/files/diff${qs({ root, path })}`),
    findFiles: (root: string, q = '', limit = 50, signal?: AbortSignal) =>
      request<FileFindResponse>(`/api/files/find${qs({ root, q, limit })}`, { signal }),
    searchFiles: (
      root: string,
      q: string,
      opts?: { caseSensitive?: boolean; regex?: boolean; limit?: number },
      signal?: AbortSignal,
    ) =>
      request<FileSearchResponse>(
        `/api/files/search${qs({
          root,
          q,
          caseSensitive: opts?.caseSensitive ? 'true' : undefined,
          regex: opts?.regex ? 'true' : undefined,
          limit: opts?.limit,
        })}`,
        { signal },
      ),
    gitStatus: (root?: string) => request<GitStatusResponse>(`/api/git/status${qs({ root })}`),
    gitDiff: (root?: string, path?: string, staged?: boolean) =>
      request<{ diff: string; repoRoot?: string }>(
        `/api/git/diff${qs({ root, path, staged: staged === undefined ? undefined : staged ? 'true' : 'false' })}`,
      ),
    gitStageHunk: (root: string, path: string, hunk: string) =>
      request<{ ok: true }>('/api/git/stage-hunk', { method: 'POST', body: JSON.stringify({ root, path, hunk }) }),
    gitWorktreeTarget: (root: string, branch: string, path?: string) =>
      request<{ targetPath: string }>(`/api/git/worktree-target${qs({ root, branch, path })}`),
    gitStage: (root: string, paths?: string[], all?: boolean) =>
      request<{ ok: true }>('/api/git/stage', { method: 'POST', body: JSON.stringify({ root, paths, all }) }),
    gitUnstage: (root: string, paths?: string[], all?: boolean) =>
      request<{ ok: true }>('/api/git/unstage', { method: 'POST', body: JSON.stringify({ root, paths, all }) }),
    gitDiscard: (root: string, paths: string[]) =>
      request<{ ok: true }>('/api/git/discard', { method: 'POST', body: JSON.stringify({ root, paths }) }),
    gitCommit: (root: string, message: string, stagedRevision?: string) =>
      request<GitCommitResult>('/api/git/commit', {
        method: 'POST',
        body: JSON.stringify({ root, message, stagedRevision }),
      }),
    gitPush: (root: string) =>
      request<{ ok: true; output: string }>('/api/git/push', { method: 'POST', body: JSON.stringify({ root }) }),
    gitBranches: (root?: string) => request<GitBranchesResponse>(`/api/git/branches${qs({ root })}`),
    gitCheckout: (root: string, branch: string, create?: boolean) =>
      request<{ ok: true }>('/api/git/checkout', { method: 'POST', body: JSON.stringify({ root, branch, create }) }),
    gitWorktrees: (root?: string) => request<GitWorktreesResponse>(`/api/git/worktrees${qs({ root })}`),
    gitCreateWorktree: (
      root: string,
      opts: { branch: string; path?: string; baseBranch?: string; createBranch?: boolean },
    ) =>
      request<{ worktree: GitWorktree }>('/api/git/worktrees', {
        method: 'POST',
        body: JSON.stringify({ root, ...opts }),
      }),
    gitRemoveWorktree: (root: string, path: string, force?: boolean) =>
      request<{ ok: true }>('/api/git/worktrees', {
        method: 'DELETE',
        body: JSON.stringify({ root, path, force }),
      }),
    previewPorts: () => request<PreviewPortsResponse>('/api/preview/ports'),
    bots: (hub = false) => request<ListBotsResponse>('/api/bots', {}, { hub }),
    createBot: (body: CreateBotRequest, hub = false) =>
      request<CreateBotResponse>('/api/bots', { method: 'POST', body: JSON.stringify(body) }, { hub }),
    updateBot: (id: string, body: UpdateBotRequest, hub = false) =>
      request<{ bot: BotSummary }>(
        `/api/bots/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify(body) },
        { hub },
      ),
    rotateBotToken: (id: string, hub = false) =>
      request<RotateBotTokenResponse>(`/api/bots/${encodeURIComponent(id)}/rotate-token`, { method: 'POST' }, { hub }),
    deleteBot: (id: string, hub = false) =>
      request<{ ok: true }>(`/api/bots/${encodeURIComponent(id)}`, { method: 'DELETE' }, { hub }),
    bindBotTarget: (id: string, body: BindBotTargetRequest, hub = false) =>
      request<{ target: BotTargetBinding; bot: BotSummary }>(
        `/api/bots/${encodeURIComponent(id)}/targets`,
        { method: 'POST', body: JSON.stringify(body) },
        { hub },
      ),
    removeBotTarget: (id: string, grantId: string, hub = false) =>
      request<{ ok: true; bot: BotSummary }>(
        `/api/bots/${encodeURIComponent(id)}/targets/${encodeURIComponent(grantId)}`,
        { method: 'DELETE' },
        { hub },
      ),
    botSessions: (id: string, opts?: { runnerId?: string; status?: string; refresh?: boolean }, hub = false) =>
      request<{ data: BotPeerSessionItem[] }>(
        `/api/bots/${encodeURIComponent(id)}/sessions${qs({
          runnerId: opts?.runnerId,
          status: opts?.status,
          refresh: opts?.refresh ? '1' : undefined,
        })}`,
        {},
        { hub },
      ),
    botAttention: (hub = false) => request<{ data: BotAttentionItem[] }>('/api/bots/attention', {}, { hub }),
    botChats: (id: string, hub = false) =>
      request<{ data: BotSessionRecord[] }>(`/api/bots/${encodeURIComponent(id)}/chats`, {}, { hub }),
    startBotChat: (id: string, body: CreateBotChatRequest = {}, hub = false) =>
      request<CreateBotChatResponse>(
        `/api/bots/${encodeURIComponent(id)}/chat`,
        { method: 'POST', body: JSON.stringify(body) },
        { hub },
      ),
    deleteBotChat: (id: string, sessionId: string, hub = false) =>
      request<{ ok: true }>(
        `/api/bots/${encodeURIComponent(id)}/chats/${encodeURIComponent(sessionId)}`,
        { method: 'DELETE' },
        { hub },
      ),
    botGrants: () => request<{ runnerId: string; data: BotGrantSummary[] }>('/api/bot-grants'),
    issueBotGrant: (body: UpsertBotGrantRequest) =>
      request<IssueBotGrantResponse>('/api/bot-grants', { method: 'POST', body: JSON.stringify(body) }),
    revokeBotGrant: (grantId: string) =>
      request<{ ok: true }>(`/api/bot-grants/${encodeURIComponent(grantId)}`, { method: 'DELETE' }),
    botAudit: (limit = 100) => request<{ data: BotAuditEntry[] }>(`/api/bot-audit${qs({ limit })}`),
  }
}

const clients = new Map<string, ReturnType<typeof createRunnerApi>>()

export function getRunnerApi(scope: string) {
  let client = clients.get(scope)
  if (!client) {
    client = createRunnerApi(scope)
    clients.set(scope, client)
  }
  return client
}

export function useRunnerApi() {
  return getRunnerApi(useRunnerId())
}

export const api = getRunnerApi(runnerId)
export const { imageUrl, fileDownloadUrl, fileVideoUrl } = api
