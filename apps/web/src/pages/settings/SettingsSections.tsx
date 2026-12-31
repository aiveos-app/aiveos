import type { AuthSessionVia, HealthResponse, Project } from '@aiveos/protocol'
import { ChevronRight, ExternalLink, FolderOpen, LogOut } from 'lucide-react'
import { type ComponentType, lazy, Suspense, useId } from 'react'
import DeviceSessionsRow from '../../components/DeviceSessionsRow'
import { DesktopSettingsSection } from '../../components/desktop/DesktopSettingsLayout'
import { InfoRow } from '../../components/InfoRow'
import { Button } from '../../components/ui/button'
import { buildLabel, builtAtLabel, halvesDiverge, serverRestartPending, uptimeLabel, WEB_BUILD } from '../../lib/build'
import { useWorkbenchStore } from '../../lib/workbench'
import type { ConnectionState } from '../../lib/ws'
import { CONN_TEXT, Detail, Section } from './common'

const MobilePairingRow = lazy(() => import('../../components/MobilePairingRow'))

export function WorkbenchSection() {
  const position = useWorkbenchStore((state) => state.agentPanePosition)
  const setPosition = useWorkbenchStore((state) => state.setAgentPanePosition)
  const groupName = useId()

  return (
    <DesktopSettingsSection section="workbench">
      <div className="px-3 py-3">
        <fieldset className="min-w-0">
          <legend className="mb-1.5 text-[13px] font-medium text-foreground">分屏顺序</legend>
          <div className="grid gap-0.5">
            <label className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[13px] text-foreground/90 hover:bg-secondary/60">
              <input
                type="radio"
                name={groupName}
                checked={position === 'start'}
                onChange={() => setPosition('start')}
                className="size-3.5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
              <span>Agent 居中，文件在右</span>
            </label>
            <label className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[13px] text-foreground/90 hover:bg-secondary/60">
              <input
                type="radio"
                name={groupName}
                checked={position === 'end'}
                onChange={() => setPosition('end')}
                className="size-3.5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
              <span>文件居中，Agent 在右</span>
            </label>
          </div>
        </fieldset>
      </div>
    </DesktopSettingsSection>
  )
}

export function WorkspaceSection({
  enabled,
  embedded,
  projects,
  defaultCwd,
  mountedAccess,
  loading,
  error,
  onPickDirectory,
  onRetryLoad,
}: {
  enabled: boolean
  embedded: boolean
  projects: Project[]
  defaultCwd: string
  mountedAccess: boolean
  loading: boolean
  error: string | null
  onPickDirectory: () => void
  onRetryLoad: () => void
}) {
  return (
    <Section section="workspace" enabled={enabled}>
      <div className={`flex min-w-0 items-center ${embedded ? 'px-3' : 'pl-4 pr-1'}`}>
        <button
          type="button"
          onClick={() => (projects.length ? onPickDirectory() : onRetryLoad())}
          disabled={loading}
          aria-label="选择工作目录"
          className={`flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-60 ${embedded ? 'min-h-12 py-1.5 hover:text-primary' : 'min-h-16 py-3'}`}
        >
          <FolderOpen className="size-5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-foreground">
              {projects.length
                ? defaultCwd.split(/[\\/]/).filter(Boolean).pop() || defaultCwd
                : loading
                  ? '读取中…'
                  : '未配置目录'}
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {projects.length ? '默认工作目录' : '点击重试'}
            </span>
          </span>
          <ChevronRight className="mr-2 size-4 shrink-0 text-muted-foreground" />
        </button>
      </div>
      <InfoRow
        label={mountedAccess ? '常用目录' : '访问范围'}
        value={<span className="tabular-nums">{projects.length} 个目录</span>}
      >
        {defaultCwd && (
          <Detail label="当前目录">
            <code>{defaultCwd}</code>
          </Detail>
        )}
        {error && <p className="text-warning">{error}</p>}
        {projects.map((project) => (
          <Detail key={project.id} label={project.isGitRepo ? `Git · ${project.gitBranch || '未命名分支'}` : '目录'}>
            <code>{project.path}</code>
          </Detail>
        ))}
        <p>{mountedAccess ? '选择默认工作目录时可浏览执行机的已挂载磁盘。' : '当前执行机仅提供工作区目录访问。'}</p>
      </InfoRow>
    </Section>
  )
}

export function SystemInfoSection({
  enabled,
  embedded,
  conn,
  serverLabel,
  onSwitchServer,
  selectedRunnerName,
  sessionVia,
  health,
  healthError,
  onRetryHealth,
}: {
  enabled: boolean
  embedded: boolean
  conn: ConnectionState
  serverLabel?: string
  onSwitchServer?: () => void
  selectedRunnerName?: string
  sessionVia?: AuthSessionVia
  health: HealthResponse | null
  healthError?: string
  onRetryHealth: () => void
}) {
  const server = health?.build
  const onDisk = health?.buildOnDisk ?? null
  const restartPending = server ? serverRestartPending(server, onDisk) : false
  const diverged = halvesDiverge(WEB_BUILD, server)
  const serverNote = !server
    ? undefined
    : [builtAtLabel(server) ? `构建于 ${builtAtLabel(server)}` : '开发模式（直接跑源码）', uptimeLabel(health?.uptime)]
        .filter(Boolean)
        .join(' · ')

  return (
    <Section section="system" enabled={enabled}>
      <InfoRow label="连接" value={<span className={CONN_TEXT[conn].tone}>{CONN_TEXT[conn].label}</span>}>
        <Detail label="访问地址">
          <code>{serverLabel ?? location.host}</code>
        </Detail>
        <Detail label="页面协议">
          <code>{location.protocol.replace(':', '').toUpperCase()}</code>
        </Detail>
        <Detail label="实时通道">{CONN_TEXT[conn].label}</Detail>
      </InfoRow>
      {!onSwitchServer && (
        <Suspense fallback={null}>
          <MobilePairingRow defaultName={selectedRunnerName} sessionVia={sessionVia} />
        </Suspense>
      )}
      {onSwitchServer && (
        <button
          type="button"
          onClick={onSwitchServer}
          className={`flex w-full items-center justify-between gap-3 text-left text-primary transition-colors hover:bg-secondary/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${embedded ? 'min-h-10 px-3 text-[13px]' : 'min-h-14 px-4 text-sm'}`}
        >
          切换服务器
          <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground/60" />
        </button>
      )}
      <InfoRow label="版本信息" value={WEB_BUILD.version}>
        <Detail label="前端版本">{WEB_BUILD.version}</Detail>
        <Detail label="前端构建">
          <code>{buildLabel(WEB_BUILD)}</code>
        </Detail>
        <p>{builtAtLabel(WEB_BUILD) ? `构建于 ${builtAtLabel(WEB_BUILD)}` : '开发模式'}</p>
        <Detail label="服务端版本">{server?.version ?? healthError ?? '读取中…'}</Detail>
        {server && (
          <Detail label="服务端构建">
            <code>{buildLabel(server)}</code>
          </Detail>
        )}
        {serverNote && <p>{serverNote}</p>}
      </InfoRow>
      {healthError && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs text-warning">
          <span role="status">{healthError}</span>
          <Button variant="ghost" size="sm" type="button" onClick={onRetryHealth}>
            重试读取系统信息
          </Button>
        </div>
      )}
      {restartPending && (
        <p role="status" className="px-4 py-3 text-xs text-warning">
          服务端有新构建，待重启生效。
        </p>
      )}
      {diverged && (
        <p role="status" className="px-4 py-3 text-xs text-warning">
          前后端构建提交不一致。
        </p>
      )}
    </Section>
  )
}

export function SecuritySection({
  enabled,
  active,
  embedded,
  SecuritySettings,
  sessionVia,
  busy,
  onLogout,
  onOpenLogoutAll,
}: {
  enabled: boolean
  active: boolean
  embedded: boolean
  SecuritySettings?: ComponentType
  sessionVia?: AuthSessionVia
  busy: boolean
  onLogout: () => void
  onOpenLogoutAll: () => void
}) {
  return (
    <Section section="security" enabled={enabled}>
      {SecuritySettings && active && (
        <Suspense fallback={<p className="px-4 py-3 text-sm text-muted-foreground">加载中…</p>}>
          <SecuritySettings />
        </Suspense>
      )}
      <DeviceSessionsRow active={active} embedded={embedded} sessionVia={sessionVia} onSelfRevoked={onLogout} />
      <div
        className={
          embedded
            ? 'divide-y divide-border/70'
            : 'mt-4 divide-y divide-border/70 overflow-hidden rounded-2xl border border-border/60 bg-card'
        }
      >
        <InfoRow label="连接保护" value={location.protocol === 'https:' ? 'HTTPS' : 'HTTP'}>
          <p>登录凭据通过 httpOnly Cookie 保存。公网访问应使用 HTTPS 反向代理。</p>
        </InfoRow>
        <button
          type="button"
          onClick={onOpenLogoutAll}
          className={`flex w-full items-center justify-between gap-3 text-left text-destructive transition-colors active:bg-destructive/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${embedded ? 'min-h-10 px-3 text-[13px] hover:bg-destructive/10' : 'min-h-14 px-4 text-sm'}`}
        >
          登出所有设备
          <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground/60" />
        </button>
        <button
          type="button"
          onClick={onLogout}
          disabled={busy}
          className={
            embedded
              ? 'flex min-h-10 w-full items-center gap-2 px-3 text-left text-[13px] text-destructive hover:bg-destructive/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50'
              : 'flex min-h-14 w-full items-center gap-2.5 px-4 text-left text-sm text-destructive active:bg-destructive/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50'
          }
        >
          <LogOut aria-hidden="true" className="size-4" />
          {busy ? '退出中…' : '退出登录'}
        </button>
      </div>
    </Section>
  )
}

export function AboutSection({ enabled, embedded }: { enabled: boolean; embedded: boolean }) {
  return (
    <Section section="about" enabled={enabled}>
      <div
        className={`flex items-center font-medium text-foreground/90 ${embedded ? 'min-h-10 px-3 text-[13px]' : 'min-h-14 px-4 py-3 text-sm'}`}
      >
        {embedded ? 'dyb出品，必属精品！' : 'AiveOS 灵舵'}
        {!embedded && <span className="ml-auto pl-3 text-xs text-muted-foreground">{WEB_BUILD.version}</span>}
      </div>
      <a
        href="https://github.com/aiveos-app/aiveos"
        target="_blank"
        rel="noopener noreferrer"
        className={`flex w-full items-center justify-between gap-3 text-primary transition-colors hover:bg-secondary/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${embedded ? 'min-h-10 px-3 text-[13px]' : 'min-h-14 px-4 py-2 text-sm'}`}
      >
        GitHub 仓库
        <ExternalLink aria-hidden="true" className="size-4 shrink-0" />
      </a>
    </Section>
  )
}
