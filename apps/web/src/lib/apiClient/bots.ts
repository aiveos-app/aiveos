import type {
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
  IssueBotGrantResponse,
  ListBotsResponse,
  RevokeBotTokenRequest,
  RevokeBotTokenResponse,
  RotateBotTokenRequest,
  RotateBotTokenResponse,
  UpdateBotRequest,
  UpsertBotGrantRequest,
} from '@aiveos/protocol'
import { qs, type RunnerRequestFn } from './http'

export function createBotsApi(request: RunnerRequestFn) {
  return {
    bots: (hub = false) => request<ListBotsResponse>('/api/bots', {}, { hub }),
    createBot: (body: CreateBotRequest, hub = false) =>
      request<CreateBotResponse>('/api/bots', { method: 'POST', body: JSON.stringify(body) }, { hub }),
    updateBot: (id: string, body: UpdateBotRequest, hub = false) =>
      request<{ bot: BotSummary }>(
        `/api/bots/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify(body) },
        { hub },
      ),
    rotateBotToken: (id: string, body?: RotateBotTokenRequest, hub = false) =>
      request<RotateBotTokenResponse>(
        `/api/bots/${encodeURIComponent(id)}/rotate-token`,
        { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) },
        { hub },
      ),
    revokeBotToken: (id: string, body?: RevokeBotTokenRequest, hub = false) =>
      request<RevokeBotTokenResponse>(
        `/api/bots/${encodeURIComponent(id)}/revoke-token`,
        { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) },
        { hub },
      ),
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
