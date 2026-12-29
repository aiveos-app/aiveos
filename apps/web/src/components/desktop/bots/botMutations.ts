import type { BotAction, BotSummary } from '@aiveos/protocol'
import { getRunnerApi } from '../../../lib/api'
import { ALL_RUNNERS_FILTER, PERMISSION_TIERS, type PermissionTier } from './botSidebarUtils'

export interface BotGrantOptions {
  formName: string
  formTier: PermissionTier
  formAllowCreate: boolean
  formRunnerFilter: string
  formSessionsByRunner: Record<string, Set<string>>
  formProjectsByRunner?: Record<string, Set<string>>
  formGrantExpiresAt?: number
}

export async function bindOrRevokeBotGrants({
  bot,
  options,
  defaultRunnerId,
  botApiScope,
  isHosted,
  useHub,
  runnerName,
}: {
  bot: BotSummary
  options: BotGrantOptions
  defaultRunnerId: string
  botApiScope: string
  isHosted: boolean
  useHub: boolean
  runnerName: (id?: string) => string | undefined
}): Promise<BotSummary> {
  const base = PERMISSION_TIERS.find((t) => t.id === options.formTier)?.actions ?? ['observe', 'read']
  const projectsByRunner = options.formProjectsByRunner ?? {}
  const targetRunnerIds = new Set<string>([
    ...Object.keys(options.formSessionsByRunner),
    ...Object.keys(projectsByRunner),
    ...bot.targets.map((t) => t.targetRunnerId),
  ])
  if (options.formAllowCreate && targetRunnerIds.size === 0) {
    targetRunnerIds.add(options.formRunnerFilter === ALL_RUNNERS_FILTER ? defaultRunnerId : options.formRunnerFilter)
  }

  let latestBot = bot
  for (const rId of targetRunnerIds) {
    if (!rId) continue
    const existing = latestBot.targets.find((t) => t.targetRunnerId === rId)
    const sessionIds = [...(options.formSessionsByRunner[rId] ?? [])]
    const projects = options.formAllowCreate ? [...(projectsByRunner[rId] ?? [])] : []
    const actions: BotAction[] = projects.length ? [...base, 'create'] : [...base]
    const scope = { sessions: sessionIds, ...(projects.length ? { projects } : {}) }

    if (!sessionIds.length && !projects.length) {
      if (!existing) continue
      if (isHosted && rId !== botApiScope) {
        await getRunnerApi(rId)
          .revokeBotGrant(existing.grantId)
          .catch(() => {})
      }
      const res = await getRunnerApi(botApiScope).removeBotTarget(latestBot.id, existing.grantId, useHub)
      latestBot = res.bot
      continue
    }

    if (isHosted && rId !== botApiScope) {
      const issued = await getRunnerApi(rId).issueBotGrant({
        ...(existing ? { grantId: existing.grantId } : {}),
        botId: latestBot.id,
        botName: options.formName.trim() || latestBot.name,
        botRunnerId: botApiScope,
        targetRunnerId: rId,
        scope,
        actions,
        ...(options.formGrantExpiresAt ? { expiresAt: options.formGrantExpiresAt } : {}),
      })
      const res = await getRunnerApi(botApiScope).bindBotTarget(
        latestBot.id,
        {
          grantId: issued.grant.grantId,
          targetRunnerId: rId,
          targetRunnerName: runnerName(rId),
          grantToken: issued.token,
          scope: issued.grant.scope,
          actions: issued.grant.actions,
          ...(issued.grant.expiresAt ? { expiresAt: issued.grant.expiresAt } : {}),
        },
        false,
      )
      latestBot = res.bot
      continue
    }

    const res = await getRunnerApi(botApiScope).bindBotTarget(
      latestBot.id,
      {
        ...(existing ? { grantId: existing.grantId } : {}),
        targetRunnerId: rId,
        targetRunnerName: runnerName(rId),
        scope,
        actions,
        ...(options.formGrantExpiresAt ? { expiresAt: options.formGrantExpiresAt } : {}),
      },
      useHub,
    )
    latestBot = res.bot
  }

  return latestBot
}
