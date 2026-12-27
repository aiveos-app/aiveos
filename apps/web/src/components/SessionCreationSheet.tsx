import { useEffect, useState } from 'react'
import type { ProviderId, ProviderStatus, RunnerInfo, SessionSummary } from '@aiveos/protocol'
import { useStore } from 'zustand'
import { lastSessionProvider } from '../lib/newSessionDefaults'
import { readProviderSnapshot } from '../lib/providerSnapshot'
import { useRunnerId } from '../lib/runnerScope'
import { getRunnerWorkspaceStore } from '../lib/workspace'
import NewSessionSheet from './NewSessionSheet'
import Sheet from './Sheet'

export type SessionProviderFilter = 'all' | ProviderId

export default function SessionCreationSheet({
  mobile = false,
  filter,
  cwd,
  runner,
  onClose,
  onCreated,
}: {
  mobile?: boolean
  filter: SessionProviderFilter
  cwd?: string
  runner?: RunnerInfo
  onClose: () => void
  onCreated: (session: SessionSummary) => void
}) {
  const scope = useRunnerId()
  const workspace = getRunnerWorkspaceStore(scope)
  const projects = useStore(workspace, (state) => state.projects)
  const loaded = useStore(workspace, (state) => state.loaded)
  const workspaceError = useStore(workspace, (state) => state.error)
  const defaultCwd = useStore(workspace, (state) => state.defaultCwd)
  const lastSessionCwd = useStore(workspace, (state) => state.lastSessionCwd)
  const [providers, setProviders] = useState<ProviderStatus[]>()
  const [provider, setProvider] = useState<ProviderId>()
  const [providerError, setProviderError] = useState(false)

  useEffect(() => {
    if (runner?.online === false) return
    let active = true
    void workspace.getState().load()
    void readProviderSnapshot(true, scope)
      .then(({ data }) => {
        if (!active) return
        setProviders(data)
        const preferred = lastSessionProvider(scope)
        setProvider(
          data.find((item) => item.id === filter && item.available)?.id ??
            data.find((item) => item.id === preferred && item.available)?.id ??
            data.find((item) => item.available)?.id ??
            data.find((item) => item.id === 'antigravity')?.id,
        )
      })
      .catch(() => {
        if (active) setProviderError(true)
      })
    return () => {
      active = false
    }
  }, [filter, runner?.online, scope, workspace])

  if (
    runner?.online === false ||
    providerError ||
    workspaceError ||
    !loaded ||
    !providers ||
    !provider ||
    !projects.length
  ) {
    const message =
      runner?.online === false
        ? 'Runner 已离线，请重新连接后再试。'
        : providerError || workspaceError
          ? '暂时无法读取代理或工作目录。'
          : !loaded || !providers
            ? '正在读取代理和工作目录…'
            : !projects.length
              ? '请先配置此 Runner 的工作目录。'
              : '此 Runner 暂无可用代理。'
    return (
      <Sheet title={runner ? `新建会话 · ${runner.name}` : '新建会话'} onClose={onClose}>
        <p className="px-4 py-8 text-sm text-muted-foreground">{message}</p>
      </Sheet>
    )
  }

  return (
    <NewSessionSheet
      mobile={mobile}
      provider={provider}
      providers={providers}
      onProviderChange={setProvider}
      onProvidersRefresh={(data) => {
        setProviders(data)
        if (!data.some((item) => item.id === provider)) setProvider(data.find((item) => item.available)?.id)
      }}
      projects={projects}
      initialCwd={cwd || lastSessionCwd || defaultCwd || projects[0]?.path || ''}
      cwdHint={cwd ? '可浏览执行机上的文件夹' : undefined}
      onClose={onClose}
      runnerName={runner?.name}
      onCreated={(session) => {
        workspace.getState().setLastSessionCwd(session.cwd)
        onCreated(session)
      }}
    />
  )
}
