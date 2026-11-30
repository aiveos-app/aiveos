import ToolbarRow from '../components/ToolbarRow'
import RunnerSelector from '../components/RunnerSelector'
import AgentProfilesSection from '../components/AgentProfilesSection'
import CodexGlobalSection from '../components/CodexGlobalSection'
import DesktopSettingsLayout, {
  DesktopSettingsSection,
  settingsSections,
  useDesktopSettings,
  type SettingsSectionId,
} from '../components/desktop/DesktopSettingsLayout'
import { useCallback, useEffect, useId, useState } from 'react'
import {
  ArrowUpCircle,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  LoaderCircle,
  LogOut,
  MoreVertical,
  Plus,
  RefreshCw,
  Settings as SettingsIcon,
} from 'lucide-react'
import type {
  AgentRuntimeId,
  AgentRuntimeStatus,
  HealthResponse,
  ProviderStatus,
  RunnerInfo,
  UpdateChannel,
  UpdateSelection,
  UpdateStatus,
} from '@aiveos/protocol'
import {
  channelLabel,
  errorLabel,
  jobRunning,
  phaseLabel,
  releaseLabel,
  releaseSelection,
  useSystemStore,
} from '../lib/system'
import CopyButton from '../components/CopyButton'
import { Hint } from '../components/ui/tooltip'
import { ApiError, useRunnerApi } from '../lib/api'
import { agentStatus } from '../lib/agentStatus'
import { runnerId as routeRunnerId, runnerSwitchUrl } from '../lib/runner'
import { useRunnerId } from '../lib/runnerScope'
import { clearRunnerSnapshot, getRunnerSnapshot, readRunnerSnapshot } from '../lib/runnerSnapshot'
import { clearProviderSnapshot, readProviderSnapshot } from '../lib/providerSnapshot'
import { runnerAdminError, runnerConnectionToken, runnerEnvBlock } from '../lib/runnerAdmin'
import { WEB_BUILD, buildLabel, builtAtLabel, halvesDiverge, serverRestartPending, uptimeLabel } from '../lib/build'
import { useRunnerSocket, type ConnectionState } from '../lib/ws'
import { useWorkbenchStore } from '../lib/workbench'
import { useWorkspaceStore } from '../lib/workspace'
import DirectoryPickerSheet from '../components/DirectoryPickerSheet'
import Sheet, { SheetPresentation } from '../components/Sheet'
import Field from '../components/Field'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select'

const CONN_TEXT: Record<ConnectionState, { label: string; tone: string }> = {
  open: { label: '已连接', tone: 'text-success' },
  connecting: { label: '连接中…', tone: 'text-warning' },
  closed: { label: '未连接', tone: 'text-destructive' },
}

/**
 * The command that fixes "not logged in", per provider.
 *
 * Written out rather than derived from the provider id because the two agents
 * do not both take a `login` subcommand: telling someone to run `claude login`
 * sends them to a command that does not exist. The follow-up text is separate
 * because Claude logs in interactively rather than as a one-shot command.
 */
const LOGIN_COMMAND: Record<string, string> = {
  codex: 'codex login',
  claude: 'claude',
  opencode: 'opencode auth login',
}

const LOGIN_FOLLOW_UP: Record<string, string> = {
  // Both paths matter, and they are not interchangeable: `claude` walks you
  // through an OAuth login against Anthropic, while a proxied/gateway setup
  // authenticates from `~/.claude/settings.json` and never logs in at all. The
  // second is the one that fails silently — no credentials, and a model list
  // that quietly reverts to the CLI's built-in catalogue.
  claude:
    '并在其中完成登录；若走内网代理或网关，改在服务器上配置它的 ~/.claude/settings.json（ANTHROPIC_BASE_URL 与凭据）',
  opencode: '并按提示选择要接入的模型提供方；AiveOS 也可以直接使用无需凭据的免费模型',
}

/**
 * Sheets are mutually exclusive, and which one is open is page state: the list
 * and the API calls live here, only the form/copy feedback lives in the sheet.
 */
type RunnerSheet =
  | { kind: 'create' }
  | { kind: 'secret'; id: string; name: string; token: string; source: 'created' | 'rotated' }
  | { kind: 'menu'; runner: RunnerInfo }
  | { kind: 'rotate'; runner: RunnerInfo }
  | { kind: 'delete'; runner: RunnerInfo }

function MobileSettingsLayout({ children }: { children: React.ReactNode; hub: boolean }) {
  return (
    <>
      <header className="safe-top shrink-0 border-b border-border bg-background/95 backdrop-blur-xl">
        <ToolbarRow>
          <h1 className="flex min-w-0 flex-1 items-center gap-2.5 pl-2 text-base font-semibold tracking-tight">
            <SettingsIcon aria-hidden="true" className="size-5 text-muted-foreground" strokeWidth={1.8} />
            设置
          </h1>
          <RunnerSelector compact />
        </ToolbarRow>
      </header>
      <div className="scroll-y min-h-0 flex-1 px-3.5 pb-6">
        <div className="mx-auto max-w-2xl">{children}</div>
      </div>
    </>
  )
}

export interface SettingsRunnerTarget {
  runners: readonly RunnerInfo[]
  section: SettingsSectionId
  onSectionChange: (section: SettingsSectionId) => void
  onSelectRunner: (runnerId: string) => void
  onRunnersChanged: (snapshot: Awaited<ReturnType<typeof readRunnerSnapshot>>) => void
  onRunnerRemoved: (runnerId: string) => void
}

interface SettingsProps {
  onLogout: () => void
  embedded?: boolean
  target?: SettingsRunnerTarget
}

export default function Settings(props: SettingsProps) {
  const runnerId = useRunnerId()
  return <RunnerSettings key={runnerId} {...props} runnerId={runnerId} />
}

function RunnerSettings({ onLogout, embedded = false, runnerId, target }: SettingsProps & { runnerId: string }) {
  const api = useRunnerApi()
  const socket = useRunnerSocket()
  const [localSection, setLocalSection] = useState<SettingsSectionId>('agents')
  const section = target?.section ?? localSection
  const setSection = target?.onSectionChange ?? setLocalSection
  const onRunnersChanged = target?.onRunnersChanged
  const unified = Boolean(target)
  const projects = useWorkspaceStore((state) => state.projects)
  const defaultCwd = useWorkspaceStore((state) => state.defaultCwd)
  const workspaceLoading = useWorkspaceStore((state) => state.loading)
  const workspaceError = useWorkspaceStore((state) => state.error)
  const loadWorkspace = useWorkspaceStore((state) => state.load)
  const setDefaultCwd = useWorkspaceStore((state) => state.setDefaultCwd)
  const [conn, setConn] = useState<ConnectionState>(socket.state)
  const [busy, setBusy] = useState(false)
  const [logoutAllOpen, setLogoutAllOpen] = useState(false)
  const [logoutAllBusy, setLogoutAllBusy] = useState(false)
  const [logoutAllError, setLogoutAllError] = useState<string | null>(null)
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [healthError, setHealthError] = useState<string>()
  const [healthAttempt, setHealthAttempt] = useState(0)
  // Hub-only runner management. `hub` stays false on a standalone server, which
  // is exactly what hides the section.
  const [hub, setHub] = useState(false)
  const [runners, setRunners] = useState<RunnerInfo[]>(() => getRunnerSnapshot()?.data ?? [])
  const [defaultRunner, setDefaultRunner] = useState(() => getRunnerSnapshot()?.default ?? '')
  const [runnerSheet, setRunnerSheet] = useState<RunnerSheet | null>(null)
  const [runnerName, setRunnerName] = useState('')
  const [runnerBusy, setRunnerBusy] = useState(false)
  const [runnerSheetError, setRunnerSheetError] = useState<string | null>(null)
  const [runnerCopied, setRunnerCopied] = useState<'connection' | 'env' | null>(null)
  const selectedRunner = (target?.runners ?? runners).find((runner) => runner.id === runnerId)
  const runnerOnline = selectedRunner?.online

  const showingSystem = !embedded || section === 'system'
  const showingRunners = !embedded || section === 'runners'
  const showingUpdates = !embedded || section === 'updates'

  useEffect(() => {
    if (showingSystem) return socket.onState(setConn)
  }, [showingSystem, socket])

  useEffect(() => {
    if (!showingSystem) return
    let cancelled = false
    setHealth(null)
    setHealthError(undefined)
    api
      .health()
      .then((h) => {
        if (cancelled) return
        setHealth(h)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setHealthError(
          runnerOnline === false || !navigator.onLine || (error instanceof ApiError && error.code === 'runner_offline')
            ? '当前执行机离线'
            : '无法读取版本信息',
        )
      })
    return () => {
      cancelled = true
    }
  }, [showingSystem, api, healthAttempt, runnerOnline])

  const reloadRunners = useCallback(async () => {
    clearRunnerSnapshot()
    const result = await readRunnerSnapshot()
    setRunners(result.data)
    setDefaultRunner(result.default)
    onRunnersChanged?.(result)
  }, [onRunnersChanged])

  // Hub-only: `/api/hub` 404 is the standalone server, where there is no runner
  // concept at all and the section below must stay hidden.
  useEffect(() => {
    if (unified) return
    let active = true
    api
      .hubMode()
      .then(() => {
        if (active) setHub(true)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [api, unified])

  useEffect(() => {
    if (unified) return
    if (!hub || (!showingRunners && !showingUpdates)) return
    let active = true
    let pending = false
    async function refresh() {
      if (pending || document.visibilityState === 'hidden') return
      pending = true
      try {
        const result = await readRunnerSnapshot()
        if (active) {
          setRunners(result.data)
          setDefaultRunner(result.default)
        }
      } catch {
        // Keep the previously loaded list available until the next refresh.
      } finally {
        pending = false
      }
    }
    void refresh()
    const timer = showingRunners ? setInterval(() => void refresh(), 10_000) : undefined
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [hub, showingRunners, showingUpdates, unified])

  function closeRunnerSheet() {
    setRunnerSheet(null)
    setRunnerSheetError(null)
    setRunnerCopied(null)
  }

  async function createRunner() {
    const name = runnerName.trim()
    if (!name || runnerBusy) return
    setRunnerBusy(true)
    setRunnerSheetError(null)
    try {
      const created = await api.createRunner(name)
      await reloadRunners().catch(() => undefined)
      setRunnerName('')
      setRunnerCopied(null)
      setRunnerSheet({ kind: 'secret', id: created.id, name: created.name, token: created.token, source: 'created' })
    } catch (error) {
      setRunnerSheetError(runnerAdminError(error))
    } finally {
      setRunnerBusy(false)
    }
  }

  async function rotateRunnerToken(runner: RunnerInfo) {
    if (runnerBusy) return
    setRunnerBusy(true)
    setRunnerSheetError(null)
    try {
      const rotated = await api.refreshRunnerToken(runner.id)
      await reloadRunners().catch(() => undefined)
      setRunnerCopied(null)
      setRunnerSheet({ kind: 'secret', id: rotated.id, name: rotated.name, token: rotated.token, source: 'rotated' })
    } catch (error) {
      setRunnerSheetError(runnerAdminError(error))
    } finally {
      setRunnerBusy(false)
    }
  }

  async function deleteRunner(runner: RunnerInfo) {
    if (runnerBusy) return
    setRunnerBusy(true)
    setRunnerSheetError(null)
    try {
      await api.deleteRunner(runner.id)
      closeRunnerSheet()
      if (target) {
        target.onRunnerRemoved(runner.id)
      } else if (runner.id === routeRunnerId && defaultRunner) {
        window.location.assign(runnerSwitchUrl(defaultRunner))
        return
      }
      await reloadRunners().catch(() => undefined)
    } catch (error) {
      setRunnerSheetError(runnerAdminError(error))
    } finally {
      setRunnerBusy(false)
    }
  }

  async function copyRunnerCredentials(format: 'connection' | 'env') {
    if (runnerSheet?.kind !== 'secret') return
    try {
      const credential = format === 'connection' ? runnerConnectionToken : runnerEnvBlock
      await navigator.clipboard.writeText(credential(runnerSheet.id, runnerSheet.token))
      setRunnerCopied(format)
      setTimeout(() => setRunnerCopied(null), 2000)
    } catch {
      setRunnerSheetError('复制失败，请手动选择文本复制。')
    }
  }

  async function logout() {
    setBusy(true)
    try {
      await api.logout()
    } finally {
      // Even if the call failed, the local session is over as far as the UI is
      // concerned — the user asked to leave.
      setBusy(false)
      onLogout()
    }
  }

  /**
   * Revokes every session, including this one. Unlike `logout` this must NOT
   * treat a failed request as success: the user is asking for a server-side
   * revocation, and pretending it happened would be a security lie.
   */
  async function logoutAll() {
    setLogoutAllBusy(true)
    setLogoutAllError(null)
    try {
      await api.logoutAll()
      setLogoutAllOpen(false)
      onLogout()
    } catch (error) {
      setLogoutAllError(error instanceof Error ? error.message : String(error))
    } finally {
      setLogoutAllBusy(false)
    }
  }

  // The build stamps. `health` is null until the request lands (and stays null if it
  // fails), which the rows show as "…" rather than as a wrong answer.
  const server = health?.build
  const onDisk = health?.buildOnDisk ?? null
  const restartPending = server ? serverRestartPending(server, onDisk) : false
  const diverged = halvesDiverge(WEB_BUILD, server)
  const serverNote = !server
    ? undefined
    : [builtAtLabel(server) ? `构建于 ${builtAtLabel(server)}` : '开发模式（直接跑源码）', uptimeLabel(health?.uptime)]
        .filter(Boolean)
        .join(' · ')
  // The Hub's own default runner is not editable; only stored credentials are.
  const managedRunners = (target?.runners ?? runners).filter((runner) => runner.managed === true)
  const Layout = embedded ? DesktopSettingsLayout : MobileSettingsLayout
  const logoutButton = (
    <button
      type="button"
      onClick={logout}
      disabled={busy}
      className={
        embedded
          ? 'flex min-h-10 w-full items-center gap-2 px-3 text-left text-[13px] text-destructive hover:bg-destructive/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50'
          : 'tap mt-8 min-h-12 w-full gap-2 rounded-2xl border border-border text-sm text-destructive active:bg-destructive/10 disabled:opacity-50'
      }
    >
      <LogOut aria-hidden="true" className="size-4" />
      {busy ? '退出中…' : '退出登录'}
    </button>
  )

  return (
    <SheetPresentation centered={embedded}>
      <div className="h-full flex flex-col overflow-hidden">
        {target && selectedRunner && (
          <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5">
            <span className="text-xs text-muted-foreground">设置执行机</span>
            <Select value={runnerId} onValueChange={target.onSelectRunner}>
              <SelectTrigger
                aria-label="设置执行机"
                title={selectedRunner.name}
                className="min-w-0 max-w-56 text-xs data-[size=default]:h-7"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {target.runners.map((runner) => (
                  <SelectItem key={runner.id} value={runner.id}>
                    {runner.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className={`text-[11px] ${selectedRunner.online ? 'text-success' : 'text-warning'}`}>
              {selectedRunner.online ? '在线' : '离线'}
            </span>
          </div>
        )}
        <Layout hub={unified || hub} section={section} onSectionChange={setSection}>
          <AgentsSection />
          {embedded && <WorkbenchSection />}

          <SystemUpdateSection active={showingUpdates} runnerName={selectedRunner?.name} unified={unified} />

          <Section section="workspace">
            <div className={`flex min-w-0 items-center ${embedded ? 'px-3' : 'pl-4 pr-1'}`}>
              <button
                type="button"
                onClick={() => (projects.length ? setPickingDirectory(true) : void loadWorkspace())}
                disabled={workspaceLoading}
                aria-label="选择工作目录"
                className={`flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-60 ${embedded ? 'min-h-12 py-1.5 hover:text-primary' : 'min-h-16 py-3'}`}
              >
                <FolderOpen className="size-5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">
                    {projects.length
                      ? defaultCwd.split(/[\\/]/).filter(Boolean).pop() || defaultCwd
                      : workspaceLoading
                        ? '读取中…'
                        : '未配置目录'}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {projects.length ? '工作目录' : '点击重试'}
                  </span>
                </span>
                <ChevronRight className="mr-2 size-4 shrink-0 text-muted-foreground" />
              </button>
            </div>
            <InfoRow label="访问范围" value={<span className="tabular-nums">{projects.length} 个根目录</span>}>
              {defaultCwd && (
                <Detail label="当前目录">
                  <code>{defaultCwd}</code>
                </Detail>
              )}
              {workspaceError && <p className="text-warning">{workspaceError}</p>}
              {projects.map((project) => (
                <Detail
                  key={project.id}
                  label={project.isGitRepo ? `Git · ${project.gitBranch || '未命名分支'}` : '目录'}
                >
                  <code>{project.path}</code>
                </Detail>
              ))}
              <p>
                {projects.length
                  ? '代理可在这些根目录及其子目录内读写文件。'
                  : '在执行机器的 AIVEOS_ROOTS 环境变量中配置根目录。'}
              </p>
            </InfoRow>
          </Section>

          {(target || hub) && (
            <Section section="runners">
              {managedRunners.map((runner) => (
                <div
                  key={runner.id}
                  className={`flex min-w-0 items-center gap-2 ${embedded ? 'min-h-10 px-3' : 'min-h-14 py-2 pl-4 pr-1'}`}
                >
                  <span
                    aria-hidden="true"
                    className={`size-1.5 shrink-0 rounded-full ${runner.online ? 'bg-success' : 'bg-muted-foreground'}`}
                  />
                  <span className="min-w-0 flex-1 truncate text-sm">
                    <span className="font-medium text-foreground/90">{runner.name}</span>
                  </span>
                  <span className={`shrink-0 text-xs ${runner.online ? 'text-success' : 'text-muted-foreground'}`}>
                    {runner.online ? '在线' : '离线'}
                  </span>
                  {/* 刷新/删除很少用且不可撤销，收在操作入口里，避免误触。 */}
                  <button
                    type="button"
                    onClick={() => {
                      setRunnerSheetError(null)
                      setRunnerSheet({ kind: 'menu', runner })
                    }}
                    className={`shrink-0 text-muted-foreground active:bg-secondary ${embedded ? 'grid size-7 place-items-center rounded-md hover:bg-secondary' : 'tap w-11'}`}
                    aria-label={`${runner.name} 的操作`}
                  >
                    <MoreVertical aria-hidden="true" className="mx-auto size-5" />
                  </button>
                </div>
              ))}
              <div className={embedded ? 'px-1.5 py-1' : 'px-3 py-2.5'}>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setRunnerName('')
                    setRunnerSheetError(null)
                    setRunnerSheet({ kind: 'create' })
                  }}
                  className={
                    embedded
                      ? 'h-8 w-full justify-start rounded-md text-[13px] text-primary'
                      : 'tap h-11 w-full justify-start rounded-xl text-sm text-primary'
                  }
                >
                  <Plus aria-hidden="true" className="size-4" /> 添加执行机
                </Button>
              </div>
            </Section>
          )}

          <Section section="system">
            <InfoRow label="连接" value={<span className={CONN_TEXT[conn].tone}>{CONN_TEXT[conn].label}</span>}>
              <Detail label="访问地址">
                <code>{location.host}</code>
              </Detail>
              <Detail label="页面协议">
                <code>{location.protocol.replace(':', '').toUpperCase()}</code>
              </Detail>
              <Detail label="实时通道">{CONN_TEXT[conn].label}</Detail>
            </InfoRow>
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
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={() => setHealthAttempt((attempt) => attempt + 1)}
                >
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

          <Section section="security">
            <InfoRow label="连接保护" value={location.protocol === 'https:' ? 'HTTPS' : 'HTTP'}>
              <p>登录凭据通过 httpOnly Cookie 保存。公网访问应使用 HTTPS 反向代理。</p>
            </InfoRow>
            <button
              type="button"
              onClick={() => {
                setLogoutAllError(null)
                setLogoutAllOpen(true)
              }}
              className={`flex w-full items-center justify-between gap-3 text-left text-destructive transition-colors active:bg-destructive/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${embedded ? 'min-h-10 px-3 text-[13px] hover:bg-destructive/10' : 'min-h-14 px-4 text-sm'}`}
            >
              登出所有设备
              <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground/60" />
            </button>
            {embedded && logoutButton}
          </Section>

          <Section section="about">
            <div
              className={`flex items-center font-medium text-foreground/90 ${embedded ? 'min-h-10 px-3 text-[13px]' : 'min-h-14 px-4 py-3 text-sm'}`}
            >
              dyb出品，必属精品！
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

          {!embedded && logoutButton}
        </Layout>

        {pickingDirectory && (
          <DirectoryPickerSheet
            projects={projects}
            initialPath={defaultCwd}
            title={selectedRunner ? `${selectedRunner.name} 的工作目录` : '全局工作目录'}
            onClose={() => setPickingDirectory(false)}
            onSelect={(cwd) => {
              setDefaultCwd(cwd)
              setPickingDirectory(false)
            }}
          />
        )}

        {logoutAllOpen && (
          <Sheet title="登出所有设备" onClose={() => setLogoutAllOpen(false)} dismissable={!logoutAllBusy}>
            <div className="space-y-4 px-4 pt-2 pb-4">
              <p className="text-[13px] text-foreground/85">
                所有设备（包括当前设备）的登录态都会立即失效，需要重新输入 PIN。
              </p>
              {logoutAllError && <p className="text-[12px] text-destructive">{logoutAllError}</p>}
              <Button
                type="button"
                variant="destructive"
                disabled={logoutAllBusy}
                onClick={() => void logoutAll()}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                {logoutAllBusy ? '处理中…' : '确认登出所有设备'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={logoutAllBusy}
                onClick={() => setLogoutAllOpen(false)}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                取消
              </Button>
            </div>
          </Sheet>
        )}

        {runnerSheet?.kind === 'create' && (
          <Sheet title="添加执行机" onClose={closeRunnerSheet}>
            <form
              onSubmit={(event) => {
                event.preventDefault()
                void createRunner()
              }}
              className="space-y-4 px-4 pt-2 pb-4"
            >
              <Field label="名称">
                <Input
                  autoFocus
                  value={runnerName}
                  onChange={(event) => setRunnerName(event.target.value)}
                  placeholder="例如：办公室机器"
                  className="h-auto py-3 text-[15px]"
                />
              </Field>
              {runnerSheetError && <p className="text-[12px] text-destructive">{runnerSheetError}</p>}
              <Button
                type="submit"
                disabled={runnerBusy || !runnerName.trim()}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                {runnerBusy ? '生成中…' : '生成令牌'}
              </Button>
            </form>
          </Sheet>
        )}

        {runnerSheet?.kind === 'secret' && (
          <Sheet title={runnerSheet.source === 'created' ? '执行机已添加' : '令牌已刷新'} onClose={closeRunnerSheet}>
            <div className="space-y-4 px-4 pt-2 pb-4">
              <p className="text-[12px] text-warning">令牌只显示这一次，关闭后无法再次查看；丢失只能在列表里刷新。</p>
              <pre className="scroll-x rounded-xl border border-border bg-secondary/60 p-3 text-[12px] leading-relaxed text-foreground/90">
                <code>{runnerConnectionToken(runnerSheet.id, runnerSheet.token)}</code>
              </pre>
              {runnerSheetError && <p className="text-[12px] text-destructive">{runnerSheetError}</p>}
              <Button
                type="button"
                onClick={() => void copyRunnerCredentials('connection')}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                {runnerCopied === 'connection' ? '已复制' : '复制连接令牌'}
              </Button>
              <p className="text-[12px] text-muted-foreground">
                在执行机运行 Runner 安装命令，按提示输入 Hub 地址并粘贴连接令牌。
              </p>
              <p className="break-all text-[12px] text-muted-foreground">Hub 地址 {window.location.origin}</p>
              <details className="space-y-3 text-[12px] text-muted-foreground">
                <summary className="cursor-pointer">Docker / 手动配置</summary>
                <pre className="scroll-x rounded-lg bg-secondary/60 p-3 text-foreground/90">
                  <code>{runnerEnvBlock(runnerSheet.id, runnerSheet.token)}</code>
                </pre>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void copyRunnerCredentials('env')}
                  className="tap h-auto w-full py-3 text-[13px]"
                >
                  {runnerCopied === 'env' ? '已复制' : '复制环境变量'}
                </Button>
                <p>
                  写入 .env.runner 后运行 <code>docker compose -f docker-compose.runner.yml up -d</code>。
                </p>
              </details>
              <Button
                type="button"
                variant="secondary"
                onClick={closeRunnerSheet}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                完成
              </Button>
            </div>
          </Sheet>
        )}

        {runnerSheet?.kind === 'menu' && (
          <Sheet title={runnerSheet.runner.name} label="执行机操作" onClose={closeRunnerSheet}>
            <div className="space-y-2 px-4 pt-2 pb-4">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setRunnerSheet({ kind: 'rotate', runner: runnerSheet.runner })}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                刷新令牌
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => setRunnerSheet({ kind: 'delete', runner: runnerSheet.runner })}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                删除执行机
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={closeRunnerSheet}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                取消
              </Button>
            </div>
          </Sheet>
        )}

        {runnerSheet?.kind === 'rotate' && (
          <Sheet title="刷新令牌" onClose={closeRunnerSheet}>
            <div className="space-y-4 px-4 pt-2 pb-4">
              <p className="text-[13px] text-foreground/85">
                「{runnerSheet.runner.name}」的旧令牌会立即失效，正在连接的执行机会断开。需要在执行机上更新
                AIVEOS_RUNNER_TOKEN 并重启容器。
              </p>
              {runnerSheetError && <p className="text-[12px] text-destructive">{runnerSheetError}</p>}
              <Button
                type="button"
                variant="destructive"
                disabled={runnerBusy}
                onClick={() => void rotateRunnerToken(runnerSheet.runner)}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                {runnerBusy ? '刷新中…' : '确认刷新'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={closeRunnerSheet}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                取消
              </Button>
            </div>
          </Sheet>
        )}

        {runnerSheet?.kind === 'delete' && (
          <Sheet title="删除执行机" onClose={closeRunnerSheet} dismissable={false}>
            <div className="space-y-4 px-4 pt-2 pb-4">
              <p className="text-[13px] text-foreground/85">
                删除「{runnerSheet.runner.name}」后，它的连接会立即断开，令牌同时作废。
              </p>
              {runnerSheetError && <p className="text-[12px] text-destructive">{runnerSheetError}</p>}
              <Button
                type="button"
                variant="destructive"
                disabled={runnerBusy}
                onClick={() => void deleteRunner(runnerSheet.runner)}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                {runnerBusy ? '删除中…' : '确认删除'}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={closeRunnerSheet}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                取消
              </Button>
            </div>
          </Sheet>
        )}
      </div>
    </SheetPresentation>
  )
}

const UPDATE_REASONS: Record<string, string> = {
  docker: 'Docker · 宿主机更新',
  windows_service: 'Windows 服务 · 更新脚本',
  development_mode: '开发模式',
  standalone: '不支持一键升级',
  update_disabled: '更新已关闭',
  update_via_hub: '随 Hub 升级',
  manager_missing: '升级管理器未安装',
}

function SystemUpdateSection({
  active,
  runnerName,
  unified = false,
}: {
  active: boolean
  runnerName?: string
  unified?: boolean
}) {
  const runnerId = useRunnerId()
  const { current, hub, currentLoading, hubLoading, currentError, hubError, load, start } = useSystemStore({
    reloadRunner: !unified,
  })
  const [confirming, setConfirming] = useState<{ which: 'current' | 'hub'; selection: UpdateSelection } | null>(null)
  const [starting, setStarting] = useState(false)
  const inRunner = Boolean(runnerId)
  const currentLabel = inRunner ? `Runner · ${runnerName || runnerId}` : 'AiveOS 灵舵'
  const runnerRunning = jobRunning(current?.job)
  const hubRunning = inRunner && jobRunning(hub?.job)

  useEffect(() => {
    if (!active) return
    void load()
    if (inRunner) void load({ hub: true })
  }, [active, load, inRunner])

  useEffect(() => {
    if (!runnerRunning && !hubRunning) return
    const timer = setInterval(() => {
      if (runnerRunning) void load()
      if (hubRunning) void load({ hub: true })
    }, 1500)
    return () => clearInterval(timer)
  }, [runnerRunning, hubRunning, load])

  async function confirm() {
    if (!confirming) return
    setStarting(true)
    try {
      await start(confirming.which === 'hub', confirming.selection)
      setConfirming(null)
    } catch {
      // The row renders the store's error.
    } finally {
      setStarting(false)
    }
  }

  return (
    <>
      <Section section="updates">
        <UpdateRow
          status={current}
          label={currentLabel}
          error={currentError}
          loading={currentLoading}
          onRetry={() => void load()}
          onCheck={() => void load({ force: true })}
          onChannel={(channel) => void load({ force: true, channel })}
          onUpgrade={(selection) => setConfirming({ which: 'current', selection })}
        />
        {inRunner && (
          <UpdateRow
            status={hub}
            label="Hub"
            error={hubError}
            loading={hubLoading}
            onRetry={() => void load({ hub: true })}
            onCheck={() => void load({ hub: true, force: true })}
            onChannel={(channel) => void load({ hub: true, force: true, channel })}
            onUpgrade={(selection) => setConfirming({ which: 'hub', selection })}
          />
        )}
      </Section>

      {confirming && (
        <Sheet
          title={`升级 ${confirming.which === 'hub' ? 'Hub' : currentLabel}`}
          onClose={() => setConfirming(null)}
          dismissable={!starting}
        >
          <div className="space-y-4 px-4 pt-2 pb-4">
            <p className="text-[13px] text-foreground/85">
              将安装{channelLabel(confirming.selection.channel)} {confirming.selection.commit.slice(0, 12)}。
              服务会重启，正在执行的任务会中断；失败会自动回到原版本。
            </p>
            <Button
              type="button"
              disabled={starting}
              onClick={() => void confirm()}
              className="tap h-auto w-full py-3.5 text-[15px]"
            >
              {starting ? '正在启动…' : '确认升级'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={starting}
              onClick={() => setConfirming(null)}
              className="tap h-auto w-full py-3.5 text-[15px]"
            >
              取消
            </Button>
          </div>
        </Sheet>
      )}
    </>
  )
}

function UpdateRow({
  status,
  label,
  error,
  loading,
  onRetry,
  onCheck,
  onChannel,
  onUpgrade,
}: {
  status: UpdateStatus | null
  label: string
  error: string | null
  loading: boolean
  onRetry: () => void
  onCheck: () => void
  onChannel: (channel: UpdateChannel) => void
  onUpgrade: (selection: UpdateSelection) => void
}) {
  const retry = error && (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="min-h-10 px-2 text-primary"
      aria-label={`重试读取 ${label} 更新状态`}
      onClick={onRetry}
      disabled={loading}
    >
      {loading ? '重试中…' : '重试'}
    </Button>
  )
  if (!status) {
    return (
      <InfoRow
        label={label}
        value={error ? <span className="text-destructive">无法读取更新状态</span> : '加载中…'}
        action={retry}
      >
        {error ? <Detail label="错误信息">{error}</Detail> : <p>正在读取更新状态…</p>}
      </InfoRow>
    )
  }
  const job = status.job
  const running = jobRunning(job)
  const failed = job?.status === 'failed' || job?.status === 'rolled_back'
  const currentVersion = `${status.current.serverVersion} / ${status.current.webVersion ?? '—'}${status.current.commit ? ` · ${status.current.commit.slice(0, 12)}` : ''}`
  const latest = status.latest ? releaseLabel(status.latest) : null
  const selection = releaseSelection(status.latest)
  const errors = new Set<string>()
  if (status.feedError && status.feedError !== 'update_not_configured') errors.add(errorLabel(status.feedError))
  if (error) errors.add(error)
  if (failed && job?.error) errors.add(errorLabel(job.error))

  let line: string
  if (error) line = running ? '暂时无法读取升级进度' : '更新操作失败'
  else if (status.sharedInstall) line = '跟随 Hub 更新'
  else if (!status.supported) line = UPDATE_REASONS[status.reason ?? ''] ?? '不支持一键升级'
  else if (running) line = phaseLabel(job?.phase)
  else if (failed) line = job?.status === 'rolled_back' ? '已回滚' : '升级失败'
  else if (status.feedError === 'update_not_configured') line = '未配置更新源'
  else if (status.feedError) line = '无法检查更新'
  else if (status.updateAvailable && latest) line = '可更新'
  else line = '已是最新'

  return (
    <div>
      <InfoRow
        label={label}
        value={
          <span className={failed || errors.size ? 'text-destructive' : status.updateAvailable ? 'text-primary' : ''}>
            {line}
          </span>
        }
        action={
          retry ||
          (status.supported &&
            !status.sharedInstall &&
            (running ? (
              <LoaderCircle aria-label="升级中" className="size-4 shrink-0 animate-spin text-muted-foreground" />
            ) : status.updateAvailable && selection ? (
              <Hint content={`升级到 ${latest}`}>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="tap size-11 text-primary"
                  disabled={loading}
                  onClick={() => onUpgrade(selection)}
                  aria-label="升级"
                >
                  <ArrowUpCircle className="size-4" />
                </Button>
              </Hint>
            ) : status.feedError === 'update_not_configured' ? null : (
              <Hint content="检查更新">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="tap size-11"
                  disabled={loading}
                  onClick={onCheck}
                  aria-label="检查更新"
                >
                  <RefreshCw className="size-4" />
                </Button>
              </Hint>
            )))
        }
      >
        <Detail label="当前版本">{currentVersion}</Detail>
        <Detail label="当前渠道">{channelLabel(status.current.channel)}</Detail>
        {status.supported && !status.sharedInstall && (
          <div className="flex items-center justify-between gap-3">
            <label className="text-[12px] text-muted-foreground" htmlFor={`update-channel-${label}`}>
              发布渠道
            </label>
            <select
              id={`update-channel-${label}`}
              className="max-w-[60%] rounded-lg border border-border bg-background px-2 py-1.5 text-[12px] text-foreground"
              disabled={loading || running}
              value={status.channel}
              onChange={(event) => onChannel(event.target.value as UpdateChannel)}
            >
              <option value="stable">正式版</option>
              <option value="latest">最新开发版</option>
            </select>
          </div>
        )}
        <Detail label="更新状态">{line}</Detail>
        {latest && <Detail label="可用版本">{latest}</Detail>}
        {status.feedError === 'update_not_configured' && <p>请在执行机配置更新源。</p>}
        {errors.size > 0 && (
          <Detail label="错误信息">
            <ul className="space-y-1 text-xs text-destructive">
              {[...errors].map((message) => (
                <li key={message} className="whitespace-pre-wrap">
                  {message}
                </li>
              ))}
            </ul>
          </Detail>
        )}
        {status.logTail && (failed || running) && (
          <Detail label="升级日志">
            <pre className="max-h-40 overflow-auto rounded-lg bg-secondary px-3 py-2 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
              {status.logTail}
            </pre>
          </Detail>
        )}
        {!status.supported && !status.sharedInstall && status.manualCommand && (
          <div className="flex items-start gap-2 rounded-xl bg-secondary p-3">
            <code className="min-w-0 flex-1 break-all text-xs">{status.manualCommand}</code>
            <CopyButton getText={() => status.manualCommand ?? ''} label="复制更新命令" />
          </div>
        )}
      </InfoRow>
    </div>
  )
}

/**
 * Agent runtime packs: the model processes' binaries, separate from this app's
 * release. Installing one is a background npm job on the executor, so this row
 * polls while `updating` is true instead of holding a request open.
 */
function AgentsSection() {
  const api = useRunnerApi()
  const runnerId = useRunnerId()
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [agents, setAgents] = useState<AgentRuntimeStatus[]>([])
  const [latest, setLatest] = useState<Record<string, string | null | undefined>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<AgentRuntimeId | null>(null)
  const [checking, setChecking] = useState<AgentRuntimeId | null>(null)

  const loadProviders = useCallback(() => {
    void readProviderSnapshot(true, runnerId)
      .then((result) => setProviders(result.data))
      .catch(() => undefined)
  }, [runnerId])

  const load = useCallback(
    async (refreshingUpdate = false) => {
      try {
        const { data } = await api.agents()
        setAgents(data)
        setError(null)
        if (refreshingUpdate && !data.some((agent) => agent.updating)) {
          clearProviderSnapshot(runnerId)
          loadProviders()
        }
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

  const updating = agents.some((agent) => agent.updating)
  useEffect(() => {
    if (!updating) return
    const timer = setInterval(() => void load(true), 1500)
    return () => clearInterval(timer)
  }, [updating, load])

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

  async function update(id: AgentRuntimeId) {
    setBusy(id)
    setError(null)
    try {
      const { data } = await api.updateAgent(id)
      setAgents(data)
      clearProviderSnapshot(runnerId)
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

        return (
          <InfoRow
            key={id}
            label={name}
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
            {(id === 'codex' || id === 'claude' || id === 'opencode' || id === 'antigravity') && (
              <AgentProfilesSection agent={id} onChanged={loadProviders} />
            )}
            {id === 'codex' && <CodexGlobalSection />}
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
                {provider?.detail && <Detail label="详情">{provider.detail}</Detail>}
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

function WorkbenchSection() {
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

function Section({ section, children }: { section: SettingsSectionId; children: React.ReactNode }) {
  const desktop = useDesktopSettings()
  if (desktop) return <DesktopSettingsSection section={section}>{children}</DesktopSettingsSection>

  const { label } = settingsSections[section]
  return (
    <section className="mt-6 first:mt-4" aria-label={label}>
      <h2 className="px-1 pb-2 text-[13px] font-medium text-muted-foreground">{label}</h2>
      <div className="surface-list overflow-hidden divide-y divide-border/70 shadow-sm">{children}</div>
    </section>
  )
}

function InfoRow({
  label,
  value,
  action,
  children,
}: {
  label: string
  value?: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
}) {
  const desktop = useDesktopSettings()
  const [open, setOpen] = useState(false)
  return (
    <>
      <div className="flex min-w-0 items-center">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`${label}详情`}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={`flex min-w-0 flex-1 items-center gap-3 text-left transition-colors active:bg-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${desktop ? 'min-h-11 px-3 hover:bg-secondary/60' : 'min-h-14 px-4'}`}
        >
          <span
            className={`font-medium text-foreground/90 ${desktop ? 'min-w-0 truncate text-sm' : 'shrink-0 text-sm'}`}
            title={desktop ? label : undefined}
          >
            {label}
          </span>
          <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{value}</span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/60" />
        </button>
        {action && (
          <div
            className={`shrink-0 pr-2 ${desktop ? '[&_.tap]:size-7 [&_.tap]:min-h-7 [&_.tap]:min-w-7 [&_.tap]:rounded-md' : ''}`}
          >
            {action}
          </div>
        )}
      </div>
      {open && (
        <Sheet
          title={label}
          closeLabel="完成"
          onClose={() => setOpen(false)}
          className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl"
        >
          <div className="space-y-5 px-5 pt-4 pb-6 text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {children}
          </div>
        </Sheet>
      )}
    </>
  )
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <div className="text-[11px] text-muted-foreground/70">{label}</div>
      <div className="text-foreground/80">{children}</div>
    </div>
  )
}
