import type {
  AuthSessionsResponse,
  BackgroundTerminalsResponse,
  CreateSessionOptions,
  HealthResponse,
  LoginResponse,
  MediaTicketResponse,
  MeResponse,
  PairingCodeResponse,
  Project,
  ProjectName,
  PushTokenRequest,
  QrLoginChallengeResponse,
  QrLoginPollResponse,
  RenameRunnerRequest,
  RunnerTokenResponse,
  SessionSummary,
  SetRunnerWorkbenchRequest,
  Transcript,
  UpdateChannel,
  UpdateJob,
  UpdateSelection,
  UpdateStatus,
  WebPushConfigResponse,
  WebPushPrefsUpdateRequest,
  WebPushSubscriptionInput,
  WebPushTestResponse,
} from '@aiveos/protocol'
import { createAgentsApi } from './apiClient/agents'
import { createBotsApi } from './apiClient/bots'
import { createFilesApi } from './apiClient/files'
import { createMemosApi } from './apiClient/memos'
import { ApiError, qs, type RequestOptions, requestForRunner, requestHub, requestRunnerHttp } from './apiClient/http'
import { type RunnerInfo, runnerId, runnerPath } from './runner'
import { useRunnerId } from './runnerScope'
import { mediaUrl } from './runtime'

export { ApiError, requestHub, requestRunnerHttp }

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
    webPushConfig: () => request<WebPushConfigResponse>('/api/push/config', undefined, { hub: true }),
    subscribeWebPush: (body: WebPushSubscriptionInput) =>
      request<{ ok: true; count: number }>(
        '/api/push/subscribe',
        { method: 'POST', body: JSON.stringify(body) },
        { hub: true },
      ),
    unsubscribeWebPush: (endpoint: string) =>
      request<{ ok: true; count: number }>(
        '/api/push/subscribe',
        { method: 'DELETE', body: JSON.stringify({ endpoint }) },
        { hub: true },
      ),
    updateWebPushPrefs: (body: WebPushPrefsUpdateRequest) =>
      request<{ ok: true; updated: boolean }>(
        '/api/push/prefs',
        { method: 'PATCH', body: JSON.stringify(body) },
        { hub: true },
      ),
    testWebPush: () => request<WebPushTestResponse>('/api/push/test', { method: 'POST' }, { hub: true }),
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
    sessionBackgroundTerminals: (id: string, signal?: AbortSignal) =>
      sessionRequest<BackgroundTerminalsResponse>(id, '/background-terminals', { signal }),
    terminateBackgroundTerminal: (id: string, processId: string) =>
      sessionRequest<{ terminated: boolean }>(id, `/background-terminals/${encodeURIComponent(processId)}/terminate`, {
        method: 'POST',
      }),

    ...createAgentsApi(request),
    ...createFilesApi(request),
    ...createBotsApi(request),
    ...createMemosApi(request),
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
