import type { AgentRuntimeId, AgentRuntimeStatus, ProviderStatus } from '@aiveos/protocol'
import { ArrowUpCircle, ChevronRight, LoaderCircle, RefreshCw } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import AgentNetworkProxySection from '../../components/AgentNetworkProxySection'
import { InfoRow } from '../../components/InfoRow'
import { Button } from '../../components/ui/button'
import { Hint } from '../../components/ui/tooltip'
import { agentStatus } from '../../lib/agentStatus'
import { useRunnerApi } from '../../lib/api'
import { clearProviderSnapshot, readProviderSnapshot } from '../../lib/providerSnapshot'
import { useRunnerId } from '../../lib/runnerScope'
import { Detail, LOGIN_COMMAND, LOGIN_FOLLOW_UP, Section } from './common'

const AgentProfilesSection = lazy(() => import('../../components/AgentProfilesSection'))
const CodexGlobalSection = lazy(() => import('../../components/CodexGlobalSection'))

/**
 * Agent runtime packs: the model processes' binaries, separate from this app's
 * release. Installing one is a background npm job on the executor, so this row
 * polls while `updating` is true instead of holding a request open.
 */
export function AgentsSection({ runnerName }: { runnerName: string }) {
  const api = useRunnerApi()
  const runnerId = useRunnerId()
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [agents, setAgents] = useState<AgentRuntimeStatus[]>([])
  const [latest, setLatest] = useState<Record<string, string | null | undefined>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<AgentRuntimeId | null>(null)
  const [checking, setChecking] = useState<AgentRuntimeId | null>(null)
  const [checkingAntigravity, setCheckingAntigravity] = useState(false)
  const [antigravityCheckError, setAntigravityCheckError] = useState<string | null>(null)

  const loadProviders = useCallback(() => {
    void readProviderSnapshot(true, runnerId)
      .then((result) => setProviders(result.data))
      .catch(() => undefined)
  }, [runnerId])

  const load = useCallback(
    async (updating: AgentRuntimeStatus[] = []) => {
      try {
        const { data } = await api.agents()
        setAgents(data)
        setError(null)
        const finished = updating.filter(({ id }) => !data.some((agent) => agent.id === id && agent.updating))
        for (const { id } of finished) clearProviderSnapshot(runnerId, id)
        if (finished.length) loadProviders()
      } catch (err) {
        setError((err as Error).message)
      }
    },
    [api, loadProviders, runnerId],
  )

  useEffect(() => {
    loadProviders()
    void load()
  }, [load, loadProviders])

  useEffect(() => {
    const updating = agents.filter((agent) => agent.updating)
    if (!updating.length) return
    const timer = setInterval(() => void load(updating), 1500)
    return () => clearInterval(timer)
  }, [agents, load])

  async function check(id: AgentRuntimeId) {
    setChecking(id)
    try {
      const result = await api.checkAgent(id)
      setLatest((prev) => ({ ...prev, [id]: result.latest }))
    } catch {
      setLatest((prev) => ({ ...prev, [id]: null }))
    } finally {
      setChecking(null)
    }
  }

  async function checkAntigravity() {
    setCheckingAntigravity(true)
    setAntigravityCheckError(null)
    try {
      const { data } = await api.providers('antigravity')
      clearProviderSnapshot(runnerId, 'antigravity')
      setProviders(data)
    } catch (err) {
      setAntigravityCheckError((err as Error).message)
    } finally {
      setCheckingAntigravity(false)
    }
  }

  async function update(id: AgentRuntimeId) {
    setBusy(id)
    setError(null)
    try {
      const { data } = await api.updateAgent(id)
      setAgents(data)
      clearProviderSnapshot(runnerId, id)
      if (!data.some((agent) => agent.updating)) loadProviders()
      setLatest((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const byId = new Map<string, AgentRuntimeStatus>(agents.map((agent) => [agent.id, agent]))
  const ids = [...new Set([...byId.keys(), ...providers.map((provider) => provider.id)])]

  return (
    <Section section="agents">
      {ids.length === 0 && <div className="px-4 py-3 text-sm text-muted-foreground">{error ?? '加载中…'}</div>}
      {ids.map((id) => {
        const agent = byId.get(id)
        const provider = providers.find((item) => item.id === id)
        const name = agent?.displayName ?? provider?.displayName ?? id
        const checked = latest[id]
        const newer = agent && checked && checked !== agent.active ? checked : null
        const status = agentStatus(agent, provider, checked)
        const showAntigravityStatus =
          id === 'antigravity' && provider && (!provider.available || provider.authenticated === false)

        return (
          <InfoRow
            key={id}
            label={name}
            dialogTitle={`${name} | ${runnerName}`}
            value={
              <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
                <span className={status.tone}>{status.label}</span>
                {status.version && (
                  <span className="font-mono text-[11px] text-muted-foreground/70">{status.version}</span>
                )}
              </span>
            }
            action={
              agent &&
              (agent.updating ? (
                <LoaderCircle aria-label="更新中" className="size-4 shrink-0 animate-spin text-muted-foreground" />
              ) : newer ? (
                <Hint content={`升级到 ${newer}`}>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="tap size-11 text-primary"
                    disabled={busy === id}
                    onClick={() => void update(agent.id)}
                    aria-label={`升级到 ${newer}`}
                  >
                    <ArrowUpCircle className="size-4" />
                  </Button>
                </Hint>
              ) : agent.satisfied ? (
                <Hint content={checked === null ? '检查失败，重试' : '检查更新'}>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="tap size-11"
                    disabled={checking === id}
                    onClick={() => void check(agent.id)}
                    aria-label="检查更新"
                  >
                    <RefreshCw className={checking === id ? 'size-4 animate-spin' : 'size-4'} />
                  </Button>
                </Hint>
              ) : (
                <Hint content={agent.active ? '更新' : '安装'}>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="tap size-11 text-primary"
                    disabled={busy === id}
                    onClick={() => void update(agent.id)}
                    aria-label={agent.active ? '更新' : '安装'}
                  >
                    <ArrowUpCircle className="size-4" />
                  </Button>
                </Hint>
              ))
            }
          >
            {showAntigravityStatus && (
              <div className="space-y-2">
                {provider.detail && <p className="text-warning">{provider.detail}</p>}
                {antigravityCheckError && (
                  <p role="alert" className="text-destructive">
                    {antigravityCheckError}
                  </p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={checkingAntigravity}
                  onClick={() => void checkAntigravity()}
                >
                  {checkingAntigravity ? '检测中…' : '重新检测代理'}
                </Button>
              </div>
            )}
            {(id === 'codex' || id === 'claude' || id === 'opencode' || id === 'antigravity') && (
              <Suspense fallback={<p className="py-2 text-xs text-muted-foreground">正在加载配置…</p>}>
                <AgentProfilesSection key={`${runnerId}:${id}:profiles`} agent={id} onChanged={loadProviders} />
                <CodexGlobalSection key={runnerId + ':' + id} agent={id} />
              </Suspense>
            )}
            {(id === 'codex' || id === 'antigravity') && (
              <AgentNetworkProxySection
                key={`${runnerId}:${id}`}
                agent={id}
                onRestart={() => {
                  clearProviderSnapshot(runnerId, id)
                  loadProviders()
                }}
              />
            )}
            {agent?.error && <p className="text-destructive">{agent.error}</p>}
            {id !== 'antigravity' && provider?.available && provider.authenticated === false && (
              <p className="text-warning">
                请在执行机器上运行 <code>{LOGIN_COMMAND[id] ?? id}</code>
                {LOGIN_FOLLOW_UP[id] ? ` ${LOGIN_FOLLOW_UP[id]}` : ''}
              </p>
            )}
            <details className="group border-t border-border/50 pt-4">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-[13px] [&::-webkit-details-marker]:hidden">
                <span>运行信息</span>
                <span className="flex items-center gap-2">
                  <span className="font-mono text-xs">{agent?.active ?? status.version}</span>
                  <ChevronRight
                    aria-hidden="true"
                    className="size-3.5 text-muted-foreground/50 transition-transform group-open:rotate-90"
                  />
                </span>
              </summary>
              <div className="space-y-3 pt-3 text-xs leading-5">
                {provider?.version && (
                  <Detail label="代理版本">
                    <code>{provider.version}</code>
                  </Detail>
                )}
                {provider?.detail && !showAntigravityStatus && <Detail label="详情">{provider.detail}</Detail>}
                {agent && (
                  <Detail label="运行时版本">
                    <code>{agent.active ?? '未找到'}</code>
                  </Detail>
                )}
                {agent && (
                  <Detail label="来源">
                    {agent.source === 'runtime' ? '运行时包' : agent.source === 'bundled' ? '内置' : '未知'}
                  </Detail>
                )}
                {agent && (
                  <Detail label="支持范围">
                    <code>{agent.supported}</code>
                  </Detail>
                )}
                {agent?.installed?.length ? <Detail label="已安装">{agent.installed.join('、')}</Detail> : null}
                {agent && (
                  <p>
                    {id === 'codex'
                      ? '更新在当前执行机进行，完成后会重启 Codex，并中断正在进行的对话。'
                      : id === 'claude'
                        ? '更新在当前执行机进行，下一次对话时生效。'
                        : '更新在当前执行机进行，重启时会中断正在进行的对话；连接外部服务时，下次启动生效。'}
                  </p>
                )}
              </div>
            </details>
          </InfoRow>
        )
      })}
      {error && ids.length > 0 && <div className="px-4 pb-2 text-xs text-destructive">{error}</div>}
    </Section>
  )
}
