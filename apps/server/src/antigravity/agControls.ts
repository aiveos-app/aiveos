import type { ApprovalPolicy } from '@aiveos/protocol'
import {
  clientError,
  modelControl,
  nativeMode,
  permissionModes,
  selectOption,
  thinkingLevels,
  values,
  type AgState,
  type Controls,
  type OpenSession,
  type TurnOptions,
} from './agTypes.js'
import { deadline } from './connection.js'
import { acpModelId } from './modelGateway.js'

export function rememberAgyModels(state: AgState, data: Controls, inspectedEfforts?: Map<string, string[]>): void {
  const model = modelControl(data.configOptions ?? [], data.models)
  if (!model?.choices.length) return
  const efforts = thinkingLevels(data)
  const previous = new Map(state.models.map((entry) => [entry.id, entry.efforts]))
  state.models = model.choices.map(({ value, name }) => ({
    id: value,
    displayName: name,
    efforts: value === model.current ? efforts : (inspectedEfforts?.get(value) ?? previous.get(value)),
  }))
  state.modelsAt = Date.now()
}

export function applySessionControls(state: AgState, session: OpenSession, data: Controls): void {
  if (data.modes) session.mode = data.modes
  const options = data.configOptions
  if (options) {
    const reportsModel = selectOption(options, 'model') || data.models !== undefined
    const hasModel = modelControl(session.options, session.legacyModels)
    session.options =
      hasModel && !reportsModel
        ? [...options, ...session.options.filter((option) => !options.some(({ id }) => id === option.id))]
        : options
  }
  if (data.models !== undefined) session.legacyModels = data.models
  else if (selectOption(data.configOptions ?? [], 'model')) session.legacyModels = undefined
  session.summary.permissionModes = permissionModes(
    { modes: session.mode, configOptions: session.options },
    session.client,
  )
  if (!session.client.unattended) state.permissionModes = session.summary.permissionModes
  const model = modelControl(session.options, session.legacyModels)
  const effort = selectOption(session.options, 'thought_level')
  const current = model?.choices.some(({ value }) => value === model.current) ? model.current : undefined
  const { gateway } = session.client
  session.summary.model = current && gateway ? gateway.byAcpId.get(current) : current
  session.summary.reasoningEffort =
    !session.client.gateway && effort?.type === 'select' ? effort.currentValue : undefined
  if (!gateway) rememberAgyModels(state, data)
}

export async function configureSessionModel(
  state: AgState,
  session: OpenSession,
  opts: TurnOptions,
  forceModel = false,
): Promise<void> {
  const { connection, gateway } = session.client
  const modelId = opts.model && gateway ? acpModelId(opts.model) : opts.model
  if (modelId) {
    const model = modelControl(session.options, session.legacyModels)
    if (!model?.choices.some((entry) => entry.value === modelId))
      throw clientError('Antigravity 当前不提供选定的模型，请重新选择。', 400)
    if (forceModel || modelId !== model.current) {
      if (model.configId !== undefined) {
        applySessionControls(
          state,
          session,
          await connection.agent.request(
            'session/set_config_option',
            { sessionId: session.nativeId, configId: model.configId, value: modelId },
            deadline(),
          ),
        )
      } else if (session.legacyModels) {
        await connection.agent.request('session/set_model', { sessionId: session.nativeId, modelId }, deadline())
        applySessionControls(state, session, { models: { ...session.legacyModels, currentModelId: modelId } })
      }
    }
  }
  if (opts.effort) {
    const option = selectOption(session.options, 'thought_level')
    if (option?.type !== 'select' || !values(option).some((entry) => entry.value === opts.effort))
      throw clientError('Antigravity 当前不支持选定的思考强度，请重新选择。', 400)
    if (opts.effort !== option.currentValue)
      applySessionControls(
        state,
        session,
        await connection.agent.request(
          'session/set_config_option',
          { sessionId: session.nativeId, configId: option.id, value: opts.effort },
          deadline(),
        ),
      )
  }
  if (modelId && session.summary.model !== opts.model) {
    if (gateway) session.stale = true
    else session.modelLookupFailed = true
    throw clientError(gateway ? 'Antigravity CLI 未应用选定的供应商模型。' : 'Antigravity CLI 未应用选定的模型。', 502)
  }
}

export async function configureNativeTurn(
  state: AgState,
  session: OpenSession,
  opts: TurnOptions,
  previous?: string | null,
): Promise<void> {
  const control = modelControl(session.options, session.legacyModels)
  const available = control?.choices ?? []
  if (!available.length && (control || session.modelLookupFailed))
    throw clientError('Antigravity 未能获取可用模型。请检查执行机的 Antigravity 登录和网络连接后重试。', 503)
  const remembered = available.find(({ value }) => value === previous)?.value
  const model = opts.model || remembered || session.summary.model || available[0]?.value
  await configureSessionModel(state, session, { ...opts, model }, session.modelLookupFailed)
}

export async function configurePermission(state: AgState, session: OpenSession, policy: ApprovalPolicy): Promise<void> {
  const mode = nativeMode(policy)
  const option = selectOption(session.options, 'mode')
  const current = option?.type === 'select' ? option.currentValue : session.mode?.currentModeId
  if (policy !== 'on-request' && !session.summary.permissionModes?.includes(policy))
    throw clientError('当前 Antigravity CLI 不支持所选权限模式。', 400)
  if (session.client.unattended !== (policy === 'never')) throw new Error('Antigravity 权限与执行进程不一致。')
  if (current && current !== mode) {
    if (option?.type === 'select') {
      applySessionControls(
        state,
        session,
        await session.client.connection.agent.request(
          'session/set_config_option',
          { sessionId: session.nativeId, configId: option.id, value: mode },
          deadline(),
        ),
      )
      const applied = selectOption(session.options, 'mode')
      if (applied?.type !== 'select' || applied.currentValue !== mode)
        throw clientError('Antigravity CLI 未应用选定的权限模式。', 502)
    } else {
      await session.client.connection.agent.request(
        'session/set_mode',
        { sessionId: session.nativeId, modeId: mode },
        deadline(),
      )
      if (session.mode) session.mode.currentModeId = mode
    }
  }
  session.summary.approvalPolicy = policy
  session.summary.sandbox = policy === 'never' ? 'danger-full-access' : 'workspace-write'
  state.prefs.set(session.summary.id, {
    approvalPolicy: policy,
    sandbox: session.summary.sandbox,
    model: session.client.gateway ? (session.summary.model ?? undefined) : undefined,
  })
}
