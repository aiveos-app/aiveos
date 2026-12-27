import type { ClientConnection } from '@agentclientprotocol/sdk'
import type { ModelInfo } from '@aiveos/protocol'
import { MODEL_TTL_MS } from '../providers/modelCache.js'
import type { ProviderProbe } from '../providers/types.js'
import { rememberAgyModels } from './agControls.js'
import { getAgyClient } from './agRuntime.js'
import {
  authRequired,
  catalogueError,
  clientError,
  loginHint,
  modelControl,
  permissionModes,
  thinkingLevels,
  type AcpClient,
  type AgState,
  type Controls,
  type InspectionOptions,
  type ModelInspection,
} from './agTypes.js'
import { closeCli, deadline } from './connection.js'
import { supplierModels } from './modelGateway.js'

export async function probeAgy(state: AgState): Promise<ProviderProbe> {
  const base = { id: state.id, displayName: state.displayName }
  try {
    const client = await getAgyClient(state)
    const { connection, info } = client
    const version = info.agentInfo?.version
    try {
      await connection.agent.request('session/list', { cwd: state.opts.workspaceRoots[0] }, deadline())
    } catch (err) {
      if (!authRequired(err)) throw err
      if (!state.opened.size) await closeCli(connection) // Next probe picks up a login completed in a terminal.
      return { ...base, version, available: true, authenticated: false, detail: loginHint }
    }
    let detail: string | undefined
    if (!state.permissionModes) {
      try {
        await probeAgyControls(state, client)
      } catch (error) {
        detail = catalogueError(error).message
      }
    }
    return {
      ...base,
      version,
      available: true,
      authenticated: true,
      permissionModes: state.permissionModes ?? ['on-request'],
      ...(detail ? { detail } : {}),
    }
  } catch (err) {
    return { ...base, available: false, detail: (err as Error).message }
  }
}

export function probeAgyControls(state: AgState, client: AcpClient): Promise<void> | undefined {
  if (!client.info.agentCapabilities?.sessionCapabilities?.close) return
  // An empty probe session is closed immediately. Share it between status and model requests.
  state.controlProbe ??= (async () => {
    const catalogue = state.models
    const { controls, efforts } = await inspectAgyModelControls(state, client, state.opts.workspaceRoots[0], {
      prefetchEfforts: !client.gateway,
    })
    if (client.connection.signal.aborted || state.stopping) return
    state.permissionModes ??= permissionModes(controls, client)
    if (!client.gateway && catalogue === state.models) rememberAgyModels(state, controls, efforts)
  })().finally(() => {
    state.controlProbe = undefined
  })
  return state.controlProbe
}

async function inspectAgyModelControls(
  state: AgState,
  client: AcpClient,
  cwd: string,
  options: InspectionOptions = {},
): Promise<ModelInspection> {
  if (client.gateway) return inspectAgyControls(client, cwd, options)
  // A timed-out session/new can leave an ACP worker behind. Keep read-only
  // model discovery in a disposable front so closing it leaves live turns alone.
  const inspection = await getAgyClient(state, undefined, false, true)
  try {
    return await inspectAgyControls(inspection, cwd, options)
  } finally {
    await closeCli(inspection.connection)
  }
}

async function inspectAgyControls(
  client: AcpClient,
  cwd: string,
  { model, prefetchEfforts }: InspectionOptions,
): Promise<ModelInspection> {
  const { agent } = client.connection
  if (!client.info.agentCapabilities?.sessionCapabilities?.close)
    throw clientError('当前 Antigravity CLI 不支持探测新会话的模型配置，请更新 agy。', 409)
  const startup = deadline(30_000)
  const result = await agent.request('session/new', { cwd, mcpServers: [] }, startup).catch((error) => {
    if (startup.cancellationSignal.aborted) throw clientError('Antigravity CLI 读取模型配置超时，请重试。', 504)
    throw error
  })
  try {
    const controls: Controls = result
    if (!model && !prefetchEfforts) return { controls }
    const current = modelControl(controls.configOptions ?? [], controls.models)
    if (model) {
      if (current?.current === model) return { controls }
      if (!current?.configId || !current.choices.some(({ value }) => value === model))
        throw clientError('Antigravity 当前无法获取选定模型的思考档位。', 400)
      return { controls: await selectInspectionModel(agent, result.sessionId, current.configId, model) }
    }
    if (!current?.configId) return { controls }

    // Reuse the first probe session to avoid paying for another session/new on each model switch.
    const efforts = new Map<string, string[]>()
    const budget = deadline(750)
    for (const { value } of current.choices) {
      if (budget.cancellationSignal.aborted) break
      if (value === current.current) continue
      try {
        const selected = await selectInspectionModel(agent, result.sessionId, current.configId, value, budget)
        efforts.set(value, thinkingLevels(selected))
      } catch {
        // An unread model keeps its on-demand lookup.
      }
    }
    return { controls, efforts }
  } finally {
    await agent.request('session/close', { sessionId: result.sessionId }, deadline())
  }
}

async function selectInspectionModel(
  agent: ClientConnection['agent'],
  sessionId: string,
  configId: string,
  model: string,
  timeout = deadline(),
): Promise<Controls> {
  const selected = await agent.request('session/set_config_option', { sessionId, configId, value: model }, timeout)
  if (modelControl(selected.configOptions ?? [])?.current !== model)
    throw clientError('Antigravity CLI 未应用选定的模型。', 502)
  return selected
}

export async function resolveAgyDefaultModel(state: AgState, cwd: string): Promise<string> {
  const supplierDefault = supplierModels(state.opts.profile?.())[0]
  if (supplierDefault) return supplierDefault
  const client = await getAgyClient(state)
  const { controls } = await inspectAgyModelControls(state, client, cwd)
  const model = modelControl(controls.configOptions ?? [], controls.models)
  if (!model?.choices.some(({ value }) => value === model.current))
    throw clientError('Antigravity CLI 未报告可用的默认模型。', 503)
  return model.current
}

export async function listAgyModels(state: AgState, model?: string, refresh = false): Promise<ModelInfo[]> {
  const profile = state.opts.profile?.()
  const models = supplierModels(profile)
  if (models.length)
    return models.map((id) => ({
      id,
      displayName: id,
      efforts: [],
      contextWindow: profile?.modelContextWindows?.[id],
    }))
  try {
    if (refresh || !state.models.length || Date.now() - state.modelsAt >= MODEL_TTL_MS) {
      const previous = state.models
      const client = await getAgyClient(state)
      if (previous === state.models) await probeAgyControls(state, client)
      // A concurrent probe or live session can also supply a newer catalogue.
      // An empty inspection leaves the old one untouched and must not renew its TTL.
      if (previous === state.models || !state.models.length)
        throw clientError('Antigravity CLI 暂未返回可选模型，请重试。', 502)
    }
    if (model && state.models.some((entry) => entry.id === model && entry.efforts === undefined)) {
      const client = await getAgyClient(state)
      const { controls } = await inspectAgyModelControls(state, client, state.opts.workspaceRoots[0], { model })
      if (!client.connection.signal.aborted && !state.stopping) rememberAgyModels(state, controls)
    }
  } catch (error) {
    throw catalogueError(error)
  }
  return state.models
}

export async function inspectAgyModel(state: AgState, model: string): Promise<ModelInfo | null> {
  const models = await listAgyModels(state, model)
  return models.find((item) => item.id === model && item.efforts !== undefined) ?? null
}
