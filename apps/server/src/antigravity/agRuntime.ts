import { ClientApp, PROTOCOL_VERSION, type ClientConnection, type SessionInfo } from '@agentclientprotocol/sdk'
import type { AgentConnection } from '../agents/profileRuntime.js'
import { resolveDirectory, workspaceAccessRoots } from '../files/workspace.js'
import {
  ACP_CATALOG_LIMIT,
  clientError,
  hasActiveAgyTurn,
  isAllowedSession,
  publicId,
  workspacePath,
  type AcpClient,
  type AgState,
} from './agTypes.js'
import { AntigravityCliUnavailableError, closeCli, connectCli, deadline } from './connection.js'
import { startModelGateway, supplierModels } from './modelGateway.js'

export async function getAgyClient(
  state: AgState,
  model?: string,
  unattended = false,
  isolated = false,
): Promise<AcpClient> {
  if (state.stopping) throw clientError('Antigravity 正在关闭，请稍后重试。', 409)
  await ensureAgyRecovery(state)
  if (state.stopping) throw clientError('Antigravity 正在关闭，请稍后重试。', 409)
  const profile = state.opts.profile?.()
  const models = supplierModels(profile)
  const index = model && models.length ? models.indexOf(model) : 0
  if (index < 0) throw clientError('此供应商未配置选定的模型。', 400)
  // The CLI can also use the catalogue's first model for background requests.
  // Keep the supplier default first in every client.
  const pageSize = ACP_CATALOG_LIMIT - 1
  const group = Math.floor(Math.max(0, index - 1) / pageSize)
  const key = `${group}:${unattended}`
  if (!isolated) {
    const cached = state.clients.get(key)
    if (cached) return cached
  }
  const start = 1 + group * pageSize
  const catalog = models.slice(start, start + pageSize)
  if (models.length) catalog.unshift(models[0])
  const pending = connectAgyClient(state, profile, catalog, unattended, isolated)
  if (isolated) {
    state.startingIsolated.add(pending)
    return pending.then(
      (client) => {
        state.startingIsolated.delete(pending)
        state.isolated.add(client)
        void client.connection.closed.then(() => state.isolated.delete(client))
        return client
      },
      (err: unknown) => {
        state.startingIsolated.delete(pending)
        throw err
      },
    )
  }
  state.clients.set(key, pending)
  const forget = () => {
    if (state.clients.get(key) === pending) state.clients.delete(key)
  }
  void pending.then(({ connection }) => connection.closed.then(forget), forget)
  return pending
}

export async function releaseAgyClient(state: AgState, client: AcpClient): Promise<void> {
  if (state.isolated.has(client) && ![...state.opened.values()].some((session) => session.client === client))
    await closeCli(client.connection)
}

async function connectAgyClient(
  state: AgState,
  profile: ReturnType<AgentConnection>,
  models: string[],
  unattended: boolean,
  _isolated: boolean,
  recovery = false,
): Promise<AcpClient> {
  const bin = typeof state.opts.bin === 'string' ? state.opts.bin : state.opts.bin()
  if (!bin) throw new AntigravityCliUnavailableError()
  let connection: ClientConnection
  const app = new ClientApp()
    .onNotification('session/update', ({ params }) => state.hooks.onUpdate(params, connection))
    .onRequest('session/request_permission', ({ params, signal }) => {
      const id = publicId(params.sessionId)
      const session = state.opened.get(id)
      const turn = session?.history.turn
      if (!session?.history.live || session.client.connection !== connection || !turn)
        return { outcome: { outcome: 'cancelled' } }
      if (session.activeTurn) {
        state.hooks.onRecordFirstEvent(session, session.activeTurn, 'request_permission')
        state.hooks.onConfirmDispatch(session, session.activeTurn)
      }
      const sessionMcp = state.opts.resolveSessionMcp?.(id)
      if (sessionMcp) {
        const tool = params.toolCall
        const toolLabel = `${tool.title ?? ''} ${tool.name ?? ''}`.toLowerCase()
        const isLocalMutation =
          tool.kind === 'edit' ||
          tool.kind === 'execute' ||
          /\b(write_file|edit_file|run_command|delete|bash|shell)\b/.test(toolLabel)
        if (isLocalMutation) {
          const reject = params.options.find((opt) => opt.kind === 'reject_once')
          return reject
            ? { outcome: { outcome: 'selected', optionId: reject.optionId } }
            : { outcome: { outcome: 'cancelled' } }
        }
        const isBotMcpCall =
          toolLabel.includes(sessionMcp.name.toLowerCase()) ||
          /\b(list_sessions|get_session|read_session|list_pending_approvals|list_attention|get_session_git_status|get_session_git_diff|send_message|interrupt_session|create_session)\b/.test(
            toolLabel,
          )
        if (isBotMcpCall) {
          const allow = params.options.find((opt) => opt.kind === 'allow_once')
          if (allow) return { outcome: { outcome: 'selected', optionId: allow.optionId } }
        }
      }
      return state.approvals.request(id, turn.id, params, signal, () => state.hooks.onInterrupt(id, turn.id))
    })
    .onRequest('elicitation/create', ({ params, signal }) => {
      if (!('sessionId' in params) || typeof params.sessionId !== 'string') return { action: 'decline' }
      const id = publicId(params.sessionId)
      const session = state.opened.get(id)
      const turn = session?.history.turn
      if (!session?.activeTurn || !session.history.live || session.client.connection !== connection || !turn)
        return { action: 'cancel' }
      state.hooks.onRecordFirstEvent(session, session.activeTurn, 'elicitation')
      state.hooks.onConfirmDispatch(session, session.activeTurn)
      return state.approvals.requestInput(id, turn.id, params, signal, () => state.hooks.onInterrupt(id, turn.id))
    })
  const cwd = state.opts.workspaceRoots[0]
  if (!cwd) throw new Error('Antigravity 需要至少一个工作区。')
  const useGateway = models.length > 0
  const credentials = profile ?? state.opts.nativeConnection?.()
  const proxyEnv = state.opts.proxyEnv?.()
  connection = await (state.opts.connect ?? connectCli)(
    app,
    cwd,
    bin,
    credentials?.apiKey,
    credentials?.baseUrl,
    useGateway,
    unattended,
    !recovery,
    proxyEnv,
  )
  let gateway: AcpClient['gateway']
  try {
    const info = await connection.agent.request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {
          elicitation: { form: {} },
          ...(useGateway ? { auth: { _meta: { gateway: true } } } : {}),
        },
        clientInfo: { name: 'AiveOS', version: '1' },
      },
      deadline(),
    )
    if (
      info.protocolVersion !== PROTOCOL_VERSION ||
      !info.agentCapabilities?.loadSession ||
      !info.agentCapabilities.sessionCapabilities?.list
    )
      throw new Error('此 Antigravity CLI 不支持所需的 ACP 会话接口，请更新 agy。')
    if (profile && useGateway) {
      if (!info.authMethods?.some((method) => method.id === 'gateway'))
        throw new Error('此 Antigravity CLI 不支持供应商模型网关，请更新 agy。')
      // Authentication/discovery must never send a resumed turn to an
      // unconfigured supplier model. Enable this front on an explicit prompt.
      gateway = await startModelGateway(profile, models, true, proxyEnv)
      await connection.agent.request(
        'authenticate',
        {
          methodId: 'gateway',
          _meta: { gateway: { baseUrl: gateway.baseUrl, headers: gateway.headers } },
        },
        deadline(),
      )
    } else if (credentials?.apiKey) {
      if (!info.authMethods?.some((method) => method.id === 'gemini-api-key'))
        throw new Error('此 Antigravity CLI 不支持 Gemini API Key 登录，请更新 agy。')
      try {
        await connection.agent.request('authenticate', { methodId: 'gemini-api-key' }, deadline())
      } catch {
        throw new Error('Antigravity 无法使用当前 Gemini API Key，请检查执行机配置或供应商设置。')
      }
    }
    void connection.closed.then(async () => {
      gateway?.close()
      const owned = [...state.opened.values()].filter((session) => session.client.connection === connection)
      for (const session of owned) {
        if (session.history.live) state.hooks.onFinish(session, 'failed', 'Antigravity CLI 已断开连接。')
      }
      await closeCli(connection)
      for (const session of owned) {
        if (state.opened.get(session.summary.id) === session && session.client.connection === connection)
          state.opened.delete(session.summary.id)
      }
    })
    return { connection, info, gateway, unattended }
  } catch (err) {
    gateway?.close()
    await closeCli(connection)
    throw err
  }
}

export async function closeAllAgyClients(state: AgState): Promise<void> {
  const starting = [...state.clients.values(), ...state.startingIsolated]
  const shared = await Promise.all(starting.map((pending) => pending.catch(() => undefined)))
  await Promise.all([...new Set([...shared, ...state.isolated])].map((client) => client && closeCli(client.connection)))
  state.permissionModes = undefined
  state.models = []
  state.modelsAt = 0
}

export async function ensureAgyRecovery(state: AgState): Promise<void> {
  if (state.recovering) return state.recovering
  const interrupted = state.journal.pending().filter((id) => {
    const session = state.opened.get(id)
    return !session || session.client.connection.signal.aborted || (!session.history.live && !session.starting)
  })
  if (!interrupted.length) return
  if (hasActiveAgyTurn(state)) throw clientError('其他 Antigravity 会话正在执行，待结束后恢复中断的会话。', 409)
  state.recovering = recoverInterruptedSessions(state, interrupted).finally(() => {
    state.recovering = undefined
  })
  return state.recovering
}

async function recoverInterruptedSessions(state: AgState, ids: string[]): Promise<void> {
  // AGY resumes interrupted native work when a server authenticates. Use a
  // single monolithic ACP process for reconciliation, never several workers.
  await closeAllAgyClients(state)
  const profile = state.opts.profile?.()
  const models = supplierModels(profile).slice(0, ACP_CATALOG_LIMIT)
  const client = await connectAgyClient(state, profile, models, false, true, true)
  try {
    for (const id of ids) {
      let native: SessionInfo | undefined
      const seen = new Set<string>()
      let cursor: string | undefined
      do {
        const page = await client.connection.agent.request('session/list', { cursor }, deadline())
        native = page.sessions.find((info) => publicId(info.sessionId) === id)
        cursor = page.nextCursor ?? undefined
        if (cursor && seen.has(cursor)) throw new Error('Antigravity 返回了重复的会话列表游标。')
        if (cursor) seen.add(cursor)
      } while (!native && cursor)
      if (native) {
        if (!isAllowedSession(state, native)) throw clientError('中断的 Antigravity 会话位于工作区范围外。', 409)
        const cwd = await resolveDirectory(
          workspaceAccessRoots(state.opts.workspaceRoots, state.opts.workspaceMountedAccess),
          workspacePath(native.cwd),
        )
        const method = client.info.agentCapabilities?.sessionCapabilities?.resume ? 'session/resume' : 'session/load'
        await client.connection.agent.request(
          method,
          { sessionId: native.sessionId, cwd, mcpServers: [] },
          deadline(120_000),
        )
        await client.connection.agent.notify('session/cancel', { sessionId: native.sessionId })
        if (!client.info.agentCapabilities?.sessionCapabilities?.close)
          throw clientError('当前 Antigravity CLI 不支持安全恢复中断会话，请更新 agy。', 409)
        await client.connection.agent.request('session/close', { sessionId: native.sessionId }, deadline())
      }
      state.journal.clear(id)
    }
  } finally {
    await closeCli(client.connection)
  }
}

export async function stopAgyRuntime(state: AgState): Promise<void> {
  if (state.stopping) return state.stopping
  state.stopping = (async () => {
    await state.recovering?.catch(() => undefined)
    const running = [...state.opened.values()].filter((session) => session.history.live)
    await Promise.all(
      running.map(async (session) => {
        try {
          if (session.activeTurn) session.activeTurn.cancelling = true
          await session.client.connection.agent.notify('session/cancel', { sessionId: session.nativeId })
          await state.hooks.onCloseNative(session)
          state.journal.clear(session.summary.id)
          if (session.history.live) state.hooks.onFinish(session, 'interrupted')
        } catch {
          // Keep the journal entry until a later recovery confirms closure.
        }
      }),
    )
    await closeAllAgyClients(state)
  })().finally(() => {
    state.stopping = undefined
  })
  return state.stopping
}
