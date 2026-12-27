import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { MemorySignal } from '@aiveos/protocol'
import type { Config } from '../config.js'
import type { AgentProvider } from '../providers/types.js'
import { hubDelivery, hubDirectoryDiscovery, hubLessonLookup, type MemoryClient } from './client.js'
import { MemoryCollector } from './collector.js'
import { FirstTurnLessons, type DirectoryDiscovery } from './lessons.js'
import { memoryProvider, workspacePath } from './scope.js'
import { MemoryOutbox } from './outbox.js'
import crypto from 'node:crypto'
import { pollRunnerMemoryPreference } from './runnerPreferences.js'
import { openSkillAction, runSkillAction, type SkillInstallAction } from './skillInstall.js'
import { workspaceMemoryEnvironment } from './environment.js'

type Uplink = { hubUrl: string; runnerId: string; token: string; ca?: Buffer }
type ClientSource = MemoryClient | (() => MemoryClient | undefined)
type MemoryPreference = () => boolean | undefined
type MemoryOperation = () => AbortSignal | undefined
let uplink: Uplink | undefined

export function configureMemoryUplink(config: Uplink) {
  uplink = config
}

export function createMemoryPreference(app: FastifyInstance, localPreference?: MemoryPreference): MemoryPreference {
  return uplink ? pollRunnerMemoryPreference(app, uplink) : (localPreference ?? (() => undefined))
}

function legacyMemoryEnabled(preference: MemoryPreference | undefined, environment: string | undefined) {
  return preference?.() ?? environment === '1'
}

function getClient(local?: ClientSource) {
  return typeof local === 'function' ? local() : local
}

export function createLessonRecall(
  runner: string,
  local?: ClientSource,
  preference?: MemoryPreference,
  discover?: DirectoryDiscovery,
  operationSignal?: MemoryOperation,
  recordRecall?: (signal: MemorySignal) => void,
) {
  if (!uplink && !local) return
  const remoteLookup = uplink && hubLessonLookup(uplink.hubUrl, uplink.runnerId, uplink.token, uplink.ca)
  return new FirstTurnLessons(
    async (query, signal) => {
      const operation = operationSignal?.()
      if (operationSignal && (!operation || operation.aborted)) return []
      const requestSignal = operation ? AbortSignal.any([signal, operation]) : signal
      const applicability = await workspaceMemoryEnvironment(query.cwd)
      if (requestSignal.aborted) return []
      const inquiry = { ...query, applicability }
      const items = remoteLookup
        ? await remoteLookup(inquiry, requestSignal)
        : await getClient(local)?.kickoffLessons(
            runner,
            inquiry,
            requestSignal,
            legacyMemoryEnabled(preference, process.env.AIVEOS_MEMORY_INJECT_LESSONS),
          )
      return requestSignal.aborted ? [] : (items ?? [])
    },
    discover,
    recordRecall,
  )
}

export function createMemorySource(
  app: FastifyInstance,
  config: Config,
  providers: AgentProvider[],
  runner: string,
  local?: ClientSource,
  preference?: MemoryPreference,
  operationSignal?: MemoryOperation,
) {
  const remoteDelivery = uplink && hubDelivery(uplink.hubUrl, uplink.runnerId, uplink.token, uplink.ca)
  const remoteDiscovery = uplink && hubDirectoryDiscovery(uplink.hubUrl, uplink.runnerId, uplink.token, uplink.ca)
  const collectionEnabled = () => {
    const operation = operationSignal?.()
    if (operationSignal && (!operation || operation.aborted)) return false
    return Boolean(remoteDelivery || getClient(local))
  }
  const recallEnabled = collectionEnabled
  const legacyCollectionEnabled = () => legacyMemoryEnabled(preference, process.env.AIVEOS_MEMORY_COLLECT)
  const tokenHash = uplink ? crypto.createHash('sha256').update(uplink.token).digest('hex') : undefined
  const skillAction = (input: unknown) => {
    const action = tokenHash
      ? openSkillAction(input, tokenHash)
      : getClient(local)
        ? (input as SkillInstallAction)
        : undefined
    if (!action) throw new Error('memory_skill_authorization_invalid')
    return runSkillAction(config, action)
  }
  if (!remoteDelivery && !local) return { providers, skillAction, collectionEnabled, recallEnabled }
  const report = (code: string) => app.log.warn(code)
  const lifetime = new AbortController()
  const checkDirectory = async (provider: string, cwd: string) => {
    if (lifetime.signal.aborted || !collectionEnabled() || !memoryProvider.test(provider)) return
    const operation = operationSignal?.()
    if (operationSignal && !operation) return
    const signals = [lifetime.signal, AbortSignal.timeout(2_000)]
    if (operation) signals.push(operation)
    const signal = AbortSignal.any(signals)
    if (signal.aborted) return
    if (remoteDiscovery) return remoteDiscovery(provider, cwd, signal)
    const result = await getClient(local)?.directoryTarget(runner, provider, cwd, signal, legacyCollectionEnabled())
    return !signal.aborted && collectionEnabled() ? result?.target?.enabled : undefined
  }
  const discovering = new Map<string, Promise<boolean>>()
  const recent = new Map<string, number>()
  const allowed = new Map<string, number>()
  const policyCache = new Map<string, { enabled: boolean; expiresAt: number }>()
  const checking = new Map<string, Promise<boolean>>()
  const POLICY_TTL_MS = 60_000
  const OFFLINE_ALLOWED_TTL_MS = 10 * 60_000
  const rememberDirectory = (key: string, enabled: boolean) => {
    policyCache.delete(key)
    const oldestPolicy = policyCache.keys().next().value
    if (policyCache.size >= 128 && oldestPolicy !== undefined) policyCache.delete(oldestPolicy)
    policyCache.set(key, { enabled, expiresAt: Date.now() + POLICY_TTL_MS })

    allowed.delete(key)
    if (!enabled) return
    const oldest = allowed.keys().next().value
    if (allowed.size >= 128 && oldest !== undefined) allowed.delete(oldest)
    allowed.set(key, Date.now() + OFFLINE_ALLOWED_TTL_MS)
  }
  const invalidateDirectory = (provider?: string, cwd?: string) => {
    if (provider && cwd) {
      const normalized = workspacePath(cwd) ?? cwd
      const key = JSON.stringify([provider, normalized])
      policyCache.delete(key)
      recent.delete(key)
      return
    }
    policyCache.clear()
    recent.clear()
  }
  const allowsCapture = (provider: string, cwd: string): Promise<boolean> => {
    if (!collectionEnabled()) return Promise.resolve(false)
    const key = JSON.stringify([provider, cwd])
    const cached = policyCache.get(key)
    if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.enabled)
    const active = checking.get(key)
    if (active) return active
    const check = checkDirectory(provider, cwd)
      .then((enabled) => {
        if (!collectionEnabled()) return false
        if (enabled === undefined) return (allowed.get(key) ?? 0) > Date.now()
        rememberDirectory(key, enabled)
        return enabled
      })
      .finally(() => checking.delete(key))
    checking.set(key, check)
    return check
  }
  const discover: DirectoryDiscovery = (provider, input) => {
    const cwd = workspacePath(input)
    if (!cwd || !collectionEnabled()) return false
    const key = JSON.stringify([provider, cwd])
    const pending = discovering.get(key)
    if (pending) return pending
    if ((recent.get(key) ?? 0) > Date.now()) return true
    if (discovering.size >= 16) return false
    const attempt = checkDirectory(provider, cwd)
      .then((registered) => {
        // False means the directory exists with its own switch off.
        if (registered === undefined || lifetime.signal.aborted || !collectionEnabled()) return false
        rememberDirectory(key, registered)
        recent.delete(key)
        const oldest = recent.keys().next().value
        if (recent.size >= 128 && oldest !== undefined) recent.delete(oldest)
        recent.set(key, Date.now() + 60_000)
        return true
      })
      .catch(() => false)
      .finally(() => discovering.delete(key))
    discovering.set(key, attempt)
    return attempt
  }
  const outbox = new MemoryOutbox(
    path.join(config.stateDir, 'memory', 'outbox.json'),
    async (signal) => {
      if (!collectionEnabled()) return 'retry'
      const result = remoteDelivery
        ? await remoteDelivery(signal)
        : await (async () => {
            const client = getClient(local)
            if (!client) return 'retry' as const
            const operation = operationSignal?.()
            if (operation) {
              const requestSignal = AbortSignal.any([lifetime.signal, operation, AbortSignal.timeout(8_000)])
              return client.ingest(runner, signal, legacyCollectionEnabled(), requestSignal)
            }
            return client.ingest(runner, signal, legacyCollectionEnabled())
          })()
      if (result !== 'accepted') {
        const key = JSON.stringify([signal.provider, signal.cwd])
        policyCache.delete(key)
        if (result === 'rejected' || result === 'unbound') allowed.delete(key)
      }
      return result
    },
    report,
    collectionEnabled,
  )
  const collector = new MemoryCollector(providers, (signals) => outbox.enqueue(signals), report, collectionEnabled, {
    discover,
    allowsCapture,
  })
  app.addHook('onClose', async () => {
    lifetime.abort()
    await collector.close()
    await outbox.close()
  })
  return {
    providers,
    collector,
    outbox,
    skillAction,
    collectionEnabled,
    recallEnabled,
    discoverDirectory: discover,
    invalidateDirectory,
  }
}
