import MobileSettingsLayout, { MobileSettingsSection } from '../components/MobileSettingsLayout'
import RunnerConnectionStatus from '../components/RunnerConnectionStatus'
import UpdateReleaseLink from '../components/UpdateReleaseLink'
import AgentNetworkProxySection from '../components/AgentNetworkProxySection'
import DesktopSettingsLayout, {
  DesktopSettingsSection,
  settingsSections,
  useDesktopSettings,
  type SettingsSectionId,
} from '../components/desktop/DesktopSettingsLayout'
import { lazy, Suspense, useCallback, useContext, useEffect, useId, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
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
} from 'lucide-react'
import type {
  AgentRuntimeId,
  AgentRuntimeStatus,
  AuthSessionVia,
  HealthResponse,
  ProviderStatus,
  RunnerInfo,
  UpdateChannel,
  UpdateReleaseInfo,
  UpdateSelection,
  UpdateStatus,
} from '@aiveos/protocol'
import {
  channelLabel,
  errorLabel,
  jobRunning,
  phaseLabel,
  preparationPending,
  releaseLabel,
  releaseSelection,
  useSystemStore,
} from '../lib/system'
import CopyButton from '../components/CopyButton'
import DeviceSessionsRow from '../components/DeviceSessionsRow'
import RunnerInstallSheet from '../components/RunnerInstallSheet'

const MemoryCenter = lazy(() => import('../components/MemoryCenter'))
const AgentProfilesSection = lazy(() => import('../components/AgentProfilesSection'))
const CodexGlobalSection = lazy(() => import('../components/CodexGlobalSection'))
const RunnerUpdateSheet = lazy(() => import('../components/RunnerUpdateSheet'))
const MobilePairingRow = lazy(() => import('../components/MobilePairingRow'))
import { Hint } from '../components/ui/tooltip'
import { ApiError, useRunnerApi } from '../lib/api'
import { useRunnerConnectionLabel, workbenchNamespace, workbenchRuntime } from '../lib/runtime'
import { InfoRow } from '../components/InfoRow'
import { agentStatus } from '../lib/agentStatus'
import { pathAfterScope, scopeFromPath, runnerSwitchUrl } from '../lib/runner'
import { SwitchRunnerContext, useRunnerId } from '../lib/runnerScope'
import {
  preferredRunner,
  readRunnerSnapshot,
  setRunnerWorkbenchEnabled,
  useRunnerSnapshot,
} from '../lib/runnerSnapshot'
import { clearProviderSnapshot, readProviderSnapshot } from '../lib/providerSnapshot'
import { runnerAdminError } from '../lib/runnerAdmin'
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
  | { kind: 'menu'; runner: RunnerInfo }
  | { kind: 'rotate'; runner: RunnerInfo }
  | { kind: 'delete'; runner: RunnerInfo }

type RunnerInstall = { id: string; name: string; token: string; rotated: boolean }

export interface SettingsRunnerTarget {
  runners: readonly RunnerInfo[]
  onSelectRunner: (runnerId: string) => void
  onRunnerRemoved: (runnerId: string) => void
}

interface SettingsProps {
  onLogout: () => void
  embedded?: boolean
  target?: SettingsRunnerTarget
  runnersOnly?: boolean
  onBack?: () => void
}

function settingsSectionId(value: string | null): SettingsSectionId | null {
  return value && Object.hasOwn(settingsSections, value) ? (value as SettingsSectionId) : null
}

function readDesktopSettingsSection(key: string): SettingsSectionId | null {
  try {
    return settingsSectionId(sessionStorage.getItem(key))
  } catch {
    return null
  }
}

function saveDesktopSettingsSection(key: string, section: SettingsSectionId) {
  try {
    sessionStorage.setItem(key, section)
  } catch {
    // Settings can still be navigated if the browser disables storage.
  }
}

export default function Settings(props: SettingsProps) {
  const runnerId = useRunnerId()
  // Adding the first Runner changes the default scope and remounts RunnerSettings.
  const [runnerInstall, setRunnerInstall] = useState<RunnerInstall>()
  return (
    <RunnerSettings
      key={runnerId}
      {...props}
      runnerId={runnerId}
      runnerInstall={runnerInstall}
      setRunnerInstall={setRunnerInstall}
    />
  )
}

function RunnerSettings({
  onLogout,
  embedded = false,
  runnerId,
  target,
  runnersOnly = false,
  onBack,
  runnerInstall,
  setRunnerInstall,
}: SettingsProps & {
  runnerId: string
  runnerInstall: RunnerInstall | undefined
  setRunnerInstall: (install: RunnerInstall | undefined) => void
}) {
  const api = useRunnerApi()
  const switchRunner = useContext(SwitchRunnerContext)
  const socket = useRunnerSocket()
  const connectionLabel = useRunnerConnectionLabel()
  const { SecuritySettings, revokeSessionsMessage, onSwitchServer, serverLabel } = workbenchRuntime()
  const { pathname, state: navigationState } = useLocation()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const desktopSectionKey = `${workbenchNamespace()}:aiveos.settings.section`
  const [rememberedSection, setRememberedSection] = useState(() =>
    embedded ? readDesktopSettingsSection(desktopSectionKey) : null,
  )
  const unified = Boolean(target)
  const projects = useWorkspaceStore((state) => state.projects)
  const defaultCwd = useWorkspaceStore((state) => state.defaultCwd)
  const mountedAccess = useWorkspaceStore((state) => state.mountedAccess)
  const workspaceLoading = useWorkspaceStore((state) => state.loading)
  const workspaceError = useWorkspaceStore((state) => state.error)
  const loadWorkspace = useWorkspaceStore((state) => state.load)
  const setDefaultCwd = useWorkspaceStore((state) => state.setDefaultCwd)
  const [conn, setConn] = useState<ConnectionState>(socket.state)
  const [busy, setBusy] = useState(false)
  const [logoutAllOpen, setLogoutAllOpen] = useState(false)
  const [logoutAllBusy, setLogoutAllBusy] = useState(false)
  const [logoutAllError, setLogoutAllError] = useState<string | null>(null)
  const [sessionVia, setSessionVia] = useState<AuthSessionVia | undefined>(undefined)
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [healthError, setHealthError] = useState<string>()
  const [healthAttempt, setHealthAttempt] = useState(0)
  const snapshot = useRunnerSnapshot()
  const hub = Boolean(snapshot)
  const runners = target?.runners ?? snapshot?.data ?? []
  const [runnerSheet, setRunnerSheet] = useState<RunnerSheet | null>(null)
  const [runnerSelectOpen, setRunnerSelectOpen] = useState(false)
  const [runnerName, setRunnerName] = useState('')
  const [runnerBusy, setRunnerBusy] = useState(false)
  const [runnerSheetError, setRunnerSheetError] = useState<string | null>(null)
  const selectedRunner = runners.find((runner) => runner.id === runnerId)
  const runnerOnline = selectedRunner?.online
  const canUseRunner = !runnersOnly && selectedRunner?.workbenchEnabled !== false
  const showUpdates = canUseRunner || workbenchRuntime().hubUpdates !== false || runners.length > 0
  const hiddenSections: SettingsSectionId[] = canUseRunner ? [] : ['agents', 'workspace', 'system']
  if (!showUpdates) hiddenSections.push('updates')
  const memorySupported = workbenchRuntime().memoryCenter === true && !runnersOnly
  if (!memorySupported) hiddenSections.push('memory')
  if (!hub && !unified) hiddenSections.push('runners')
  const mobileHiddenSections = [...hiddenSections, 'workbench' as const]
  const requestedSection = settingsSectionId(searchParams.get('section'))
  const requestedRunner = searchParams.get('runner')
  const linkedDesktopSection =
    embedded &&
    pathAfterScope(pathname) === '/settings' &&
    (!requestedRunner || requestedRunner === runnerId) &&
    requestedSection &&
    !hiddenSections.includes(requestedSection)
      ? requestedSection
      : null
  const defaultDesktopSection = canUseRunner ? 'agents' : hub || unified ? 'runners' : 'workbench'
  const desktopSection =
    linkedDesktopSection ??
    (rememberedSection && !hiddenSections.includes(rememberedSection) ? rememberedSection : defaultDesktopSection)
  const mobileSection = requestedSection && !mobileHiddenSections.includes(requestedSection) ? requestedSection : null
  const section = embedded ? desktopSection : mobileSection
  const showSection = (id: SettingsSectionId) => section === id
  const showingSystem = canUseRunner && section === 'system'

  function openDesktopSection(id: SettingsSectionId) {
    setRememberedSection(id)
    saveDesktopSettingsSection(desktopSectionKey, id)
    if (!searchParams.has('section')) return
    const next = new URLSearchParams(searchParams)
    next.delete('section')
    setSearchParams(next, { replace: true })
  }

  useEffect(() => {
    if (!linkedDesktopSection) return
    setRememberedSection(linkedDesktopSection)
    saveDesktopSettingsSection(desktopSectionKey, linkedDesktopSection)
  }, [desktopSectionKey, linkedDesktopSection])

  function openMobileSection(id: SettingsSectionId) {
    const next = new URLSearchParams(searchParams)
    next.set('section', id)
    setSearchParams(next, { state: { fromSettingsOverview: true } })
  }

  function backToMobileOverview() {
    if (navigationState?.fromSettingsOverview === true) {
      navigate(-1)
      return
    }
    const next = new URLSearchParams(searchParams)
    next.delete('section')
    setSearchParams(next, { replace: true })
  }

  useEffect(() => {
    if (embedded) return
    if (mobileSection !== 'workspace') setPickingDirectory(false)
    if (mobileSection !== 'security') setLogoutAllOpen(false)
    if (mobileSection !== 'runners') setRunnerSheet(null)
  }, [embedded, mobileSection])

  useEffect(() => {
    if (showingSystem) return socket.onState(setConn)
  }, [showingSystem, socket])

  const showingAuthSection = showingSystem || section === 'security'
  useEffect(() => {
    if (!showingAuthSection) return
    let cancelled = false
    api
      .me()
      .then((me) => {
        if (!cancelled && me.sessionVia) setSessionVia(me.sessionVia)
      })
      .catch(() => {
        // Older servers omit sessionVia; fall back to default.
      })
    return () => {
      cancelled = true
    }
  }, [showingAuthSection, api])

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

  const reloadRunners = () => readRunnerSnapshot(true)

  function closeRunnerSheet() {
    setRunnerSheet(null)
    setRunnerSheetError(null)
  }

  async function createRunner() {
    const name = runnerName.trim()
    if (!name || runnerBusy) return
    setRunnerBusy(true)
    setRunnerSheetError(null)
    try {
      const created = await api.createRunner(name)
      setRunnerName('')
      closeRunnerSheet()
      setRunnerInstall({ id: created.id, name: created.name, token: created.token, rotated: false })
      await reloadRunners().catch(() => undefined)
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
      closeRunnerSheet()
      setRunnerInstall({ id: rotated.id, name: rotated.name, token: rotated.token, rotated: true })
      await reloadRunners().catch(() => undefined)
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
      }
      const result = await reloadRunners().catch(() => undefined)
      const fallback = result && preferredRunner(result)
      if (!target && runner.id === runnerId && fallback) {
        const nextUrl = runnerSwitchUrl(fallback.id)
        if (switchRunner) switchRunner(nextUrl)
        else window.location.assign(nextUrl)
      }
    } catch (error) {
      setRunnerSheetError(runnerAdminError(error))
    } finally {
      setRunnerBusy(false)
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
  const configurableRunners = runners.filter((runner) => runner.workbenchEnabled !== undefined || runner.managed)
  const logoutButton = (
    <button
      type="button"
      onClick={logout}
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
  )

  const content = (
    <>
      {canUseRunner && showSection('agents') && (
        <AgentsSection runnerName={selectedRunner?.name || runnerId || '本机'} />
      )}
      {embedded && showSection('workbench') && <WorkbenchSection />}

      {showUpdates && showSection('updates') && (
        <SystemUpdateSection
          active={section === 'updates'}
          showCurrent={canUseRunner}
          runnerName={selectedRunner?.name}
          runners={runners}
          unified={unified}
        />
      )}

      <Section section="memory" enabled={memorySupported && showSection('memory')}>
        <Suspense fallback={<p className="px-4 py-6 text-sm text-muted-foreground">正在加载记忆中心…</p>}>
          <MemoryCenter runnerId={runnerId} runnerName={selectedRunner?.name} active={section === 'memory'} />
        </Suspense>
      </Section>

      <Section section="workspace" enabled={canUseRunner && showSection('workspace')}>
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
          {workspaceError && <p className="text-warning">{workspaceError}</p>}
          {projects.map((project) => (
            <Detail key={project.id} label={project.isGitRepo ? `Git · ${project.gitBranch || '未命名分支'}` : '目录'}>
              <code>{project.path}</code>
            </Detail>
          ))}
          <p>{mountedAccess ? '选择默认工作目录时可浏览执行机的已挂载磁盘。' : '当前执行机仅提供工作区目录访问。'}</p>
        </InfoRow>
      </Section>

      {(target || hub) && showSection('runners') && (
        <Section
          section="runners"
          action={
            <Hint content="添加执行机">
              <Button
                type="button"
                variant="ghost"
                size={embedded ? 'icon-sm' : 'sm'}
                aria-label="添加执行机"
                className={embedded ? 'text-primary' : 'min-h-11 gap-2 px-3 text-primary'}
                onClick={() => {
                  setRunnerName('')
                  setRunnerSheetError(null)
                  setRunnerSheet({ kind: 'create' })
                }}
              >
                <Plus aria-hidden="true" />
                {!embedded && '添加执行机'}
              </Button>
            </Hint>
          }
        >
          {!embedded && configurableRunners.length === 0 && (
            <p className="px-4 py-4 text-sm text-muted-foreground">暂无可管理的执行机</p>
          )}
          {configurableRunners.map((runner) => {
            const status = runner.online ? '在线' : '离线'
            const connection =
              runner.online && runner.workbenchEnabled !== false ? connectionLabel(runner.id) : undefined
            const statusHint = connection && connection !== status ? `${status} · ${connection}` : status
            return (
              <div
                key={runner.id}
                className={`flex min-w-0 flex-wrap items-center gap-1.5 ${embedded ? 'min-h-10 px-3 py-1' : 'min-h-14 px-3 py-2'}`}
              >
                <Hint content={statusHint}>
                  <span role="img" aria-label={status} className="grid size-4 shrink-0 place-items-center">
                    <span
                      aria-hidden="true"
                      className={`size-1.5 rounded-full ${runner.online ? 'bg-success' : 'bg-muted-foreground'}`}
                    />
                  </span>
                </Hint>
                <div className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground/90" title={runner.name}>
                    {runner.name}
                  </span>
                  {!embedded && (
                    <span className="block text-xs text-muted-foreground">
                      {status}
                      {runner.workbenchEnabled !== undefined &&
                        (runner.workbenchEnabled ? ' · 工作台已启用' : ' · 工作台已停用')}
                    </span>
                  )}
                </div>
                {runner.workbenchEnabled !== undefined && <RunnerWorkbenchSwitch runner={runner} compact={embedded} />}
                {runner.managed && (
                  <Hint content="更多操作">
                    <Button
                      type="button"
                      variant="ghost"
                      size={embedded ? 'icon-sm' : 'icon'}
                      aria-label={`${runner.name} 的操作`}
                      className={embedded ? 'text-muted-foreground' : 'size-11 text-muted-foreground'}
                      onClick={() => {
                        setRunnerSheetError(null)
                        setRunnerSheet({ kind: 'menu', runner })
                      }}
                    >
                      <MoreVertical aria-hidden="true" />
                    </Button>
                  </Hint>
                )}
              </div>
            )
          })}
        </Section>
      )}

      <Section section="system" enabled={canUseRunner && showSection('system')}>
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
            <MobilePairingRow defaultName={selectedRunner?.name} sessionVia={sessionVia} />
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
            <Button variant="ghost" size="sm" type="button" onClick={() => setHealthAttempt((attempt) => attempt + 1)}>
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

      <Section section="security" enabled={showSection('security')}>
        {SecuritySettings && section === 'security' && (
          <Suspense fallback={<p className="px-4 py-3 text-sm text-muted-foreground">加载中…</p>}>
            <SecuritySettings />
          </Suspense>
        )}
        <DeviceSessionsRow
          active={section === 'security'}
          embedded={embedded}
          sessionVia={sessionVia}
          onSelfRevoked={onLogout}
        />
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
        {logoutButton}
      </Section>

      <Section section="about" enabled={showSection('about')}>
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
    </>
  )

  return (
    <SheetPresentation centered={embedded}>
      <div className="h-full flex flex-col overflow-hidden">
        {target && selectedRunner && (
          <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5">
            <span className="text-xs text-muted-foreground">设置执行机</span>
            <Select
              open={runnerSelectOpen}
              onOpenChange={setRunnerSelectOpen}
              value={runnerId}
              onValueChange={target.onSelectRunner}
            >
              <SelectTrigger
                aria-label="设置执行机"
                title={selectedRunner.name}
                className="min-w-0 max-w-56 text-xs data-[size=default]:h-7"
              >
                <SelectValue>{selectedRunner.name}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {target.runners.map((runner) => (
                  <SelectItem key={runner.id} value={runner.id} textValue={runner.name}>
                    <span className="max-w-40 truncate">{runner.name}</span>
                    <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                      {runnerSelectOpen && <RunnerConnectionStatus runner={runner} />}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className={`text-[11px] ${selectedRunner.online ? 'text-success' : 'text-warning'}`}>
              {selectedRunner.online ? '在线' : '离线'}
            </span>
          </div>
        )}
        {embedded ? (
          <DesktopSettingsLayout
            section={desktopSection}
            onSectionChange={openDesktopSection}
            hiddenSections={hiddenSections}
          >
            {content}
          </DesktopSettingsLayout>
        ) : (
          <MobileSettingsLayout
            section={mobileSection}
            onSectionChange={openMobileSection}
            onBackToOverview={backToMobileOverview}
            hiddenSections={mobileHiddenSections}
            onBack={onBack}
          >
            {content}
          </MobileSettingsLayout>
        )}

        {canUseRunner && showSection('workspace') && pickingDirectory && (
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

        {showSection('security') && logoutAllOpen && (
          <Sheet title="登出所有设备" onClose={() => setLogoutAllOpen(false)} dismissable={!logoutAllBusy}>
            <div className="space-y-4 px-4 pt-2 pb-4">
              <p className="text-[13px] text-foreground/85">
                {revokeSessionsMessage ?? '所有设备（包括当前设备）的登录态都会立即失效，需要重新输入 PIN。'}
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

        {showSection('runners') && runnerSheet?.kind === 'create' && (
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
                {runnerBusy ? '添加中…' : '添加并生成安装命令'}
              </Button>
            </form>
          </Sheet>
        )}

        {runnerInstall && <RunnerInstallSheet {...runnerInstall} onClose={() => setRunnerInstall(undefined)} />}

        {showSection('runners') && runnerSheet?.kind === 'menu' && (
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

        {showSection('runners') && runnerSheet?.kind === 'rotate' && (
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

        {showSection('runners') && runnerSheet?.kind === 'delete' && (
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

function RunnerWorkbenchSwitch({ runner, compact }: { runner: RunnerInfo; compact: boolean }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const enabled = runner.workbenchEnabled !== false

  async function toggle() {
    setSaving(true)
    setError(undefined)
    try {
      await setRunnerWorkbenchEnabled(runner.id, !enabled)
    } catch (error) {
      setError(`保存失败：${runnerAdminError(error)}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Hint content="在工作台启用">
        <button
          type="button"
          role="switch"
          aria-label={`在工作台启用 ${runner.name}`}
          aria-checked={enabled}
          disabled={saving}
          onClick={() => void toggle()}
          className={`grid shrink-0 place-items-center rounded-md hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 ${compact ? 'h-8 px-1.5' : 'size-11'}`}
        >
          <span
            aria-hidden="true"
            className={`relative h-4 w-7 rounded-full ${enabled ? 'bg-primary' : 'bg-muted-foreground/50'}`}
          >
            <span
              className={`absolute top-0.5 left-0.5 size-3 rounded-full bg-background shadow-sm transition-transform ${enabled ? 'translate-x-3' : ''}`}
            />
          </span>
        </button>
      </Hint>
      {error && (
        <p role="alert" className="basis-full pb-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </>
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
  showCurrent,
  runnerName,
  runners,
  unified = false,
}: {
  active: boolean
  showCurrent: boolean
  runnerName?: string
  runners: readonly RunnerInfo[]
  unified?: boolean
}) {
  const runnerId = useRunnerId()
  const inRunner = Boolean(runnerId)
  const canUpdateRunners = runners.some((runner) => !showCurrent || runner.id !== runnerId)
  const {
    current,
    hub,
    currentLoading,
    hubLoading,
    currentSubmitting,
    hubSubmitting,
    currentError,
    hubError,
    load,
    start,
  } = useSystemStore({ reloadRunner: !unified && !canUpdateRunners })
  const [confirming, setConfirming] = useState<{
    which: 'current' | 'hub'
    selection: UpdateSelection
    release: UpdateReleaseInfo
  } | null>(null)
  const [batch, setBatch] = useState<{ channel?: UpdateChannel }>()
  const submitting = confirming?.which === 'hub' ? hubSubmitting : currentSubmitting
  const showHubUpdate = (inRunner || !showCurrent) && workbenchRuntime().hubUpdates !== false
  const currentLabel = inRunner ? `Runner · ${runnerName || runnerId}` : 'AiveOS 灵舵'
  const runnerRunning = showCurrent && jobRunning(current?.job)
  const hubRunning = showHubUpdate && jobRunning(hub?.job)
  const pollRunner = runnerRunning || (active && showCurrent && (current?.checking || preparationPending(current)))
  const pollHub = hubRunning || (active && showHubUpdate && (hub?.checking || preparationPending(hub)))
  const pollInterval = runnerRunning || hubRunning || current?.checking || hub?.checking ? 1500 : 5000

  useEffect(() => {
    if (!active) return
    if (showCurrent) void load()
    if (showHubUpdate) void load({ hub: true })
  }, [active, load, showCurrent, showHubUpdate])

  useEffect(() => {
    if (!pollRunner && !pollHub) return
    const timer = setInterval(() => {
      if (pollRunner) void load()
      if (pollHub) void load({ hub: true })
    }, pollInterval)
    return () => clearInterval(timer)
  }, [pollRunner, pollHub, pollInterval, load])

  async function confirm() {
    if (!confirming) return
    try {
      await start(confirming.which === 'hub', confirming.selection)
      setConfirming((current) => (current === confirming ? null : current))
    } catch {
      // The row renders the store's error.
    }
  }

  const showVersionRows = showCurrent || showHubUpdate
  const runnerUpdateAction = canUpdateRunners && (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-haspopup="dialog"
      className={`tap gap-1.5 text-xs text-muted-foreground hover:text-foreground ${
        showVersionRows ? 'px-2' : 'min-h-11 w-full justify-start rounded-none px-4'
      }`}
      onClick={() => setBatch({ channel: showCurrent ? current?.channel : undefined })}
    >
      <ArrowUpCircle aria-hidden="true" className="size-4" strokeWidth={1.7} />
      {runners.length > 1 ? '批量更新' : '更新执行机'}
    </Button>
  )

  return (
    <>
      <Section section="updates" action={showVersionRows ? runnerUpdateAction : undefined}>
        {!showVersionRows && runnerUpdateAction}
        {showCurrent && (
          <UpdateRow
            status={current}
            label={currentLabel}
            error={currentError}
            loading={currentLoading}
            submitting={currentSubmitting}
            onRetry={() => void load({ force: true })}
            onCheck={() => void load({ force: true })}
            onChannel={(channel) => void load({ force: true, channel })}
            onUpgrade={(selection, release) => {
              if (canUpdateRunners) setBatch({ channel: selection.channel })
              else setConfirming({ which: 'current', selection, release })
            }}
          />
        )}
        {showHubUpdate && (
          <UpdateRow
            status={hub}
            label="Hub"
            error={hubError}
            loading={hubLoading}
            submitting={hubSubmitting}
            onRetry={() => void load({ hub: true, force: true })}
            onCheck={() => void load({ hub: true, force: true })}
            onChannel={(channel) => void load({ hub: true, force: true, channel })}
            onUpgrade={(selection, release) => setConfirming({ which: 'hub', selection, release })}
          />
        )}
      </Section>

      {batch && (
        <Suspense fallback={null}>
          <RunnerUpdateSheet
            initialRunners={runners}
            includeDisabled
            preferred={batch.channel ? { id: runnerId, channel: batch.channel } : undefined}
            onClose={() => {
              setBatch(undefined)
              if (showCurrent) void load()
            }}
          />
        </Suspense>
      )}
      {confirming && (
        <Sheet
          title={`升级 ${confirming.which === 'hub' ? 'Hub' : currentLabel}`}
          onClose={() => setConfirming(null)}
          closeLabel={submitting ? '关闭' : '取消'}
        >
          <div className="space-y-4 px-4 pt-2 pb-4">
            <p className="text-[13px] text-foreground/85">
              将安装{channelLabel(confirming.selection.channel)} {confirming.selection.commit.slice(0, 12)}。
              服务会重启，正在执行的任务会中断；失败会自动回到原版本。
            </p>
            <UpdateReleaseLink release={confirming.release} />
            <Button
              type="button"
              disabled={submitting}
              onClick={() => void confirm()}
              className="tap h-auto w-full py-3.5 text-[15px]"
            >
              {submitting ? '正在提交升级…' : '确认升级'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setConfirming(null)}
              className="tap h-auto w-full py-3.5 text-[15px]"
            >
              {submitting ? '关闭' : '取消'}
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
  submitting,
  onRetry,
  onCheck,
  onChannel,
  onUpgrade,
}: {
  status: UpdateStatus | null
  label: string
  error: string | null
  loading: boolean
  submitting: boolean
  onRetry: () => void
  onCheck: () => void
  onChannel: (channel: UpdateChannel) => void
  onUpgrade: (selection: UpdateSelection, release: UpdateReleaseInfo) => void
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
  const checking = (loading || status.checking) && !running
  const failed = job?.status === 'failed' || job?.status === 'rolled_back'
  const currentVersion = `${status.current.serverVersion} / ${status.current.webVersion ?? '—'}${status.current.commit ? ` · ${status.current.commit.slice(0, 12)}` : ''}`
  const release = status.latest
  const latest = release ? releaseLabel(release) : null
  const selection = releaseSelection(release)
  const errors = new Set<string>()
  if (status.feedError && !status.checking && status.feedError !== 'update_not_configured') {
    errors.add(errorLabel(status.feedError))
  }
  if (error) errors.add(error)
  if (failed && job?.error) errors.add(errorLabel(job.error))
  if (status.preparationError) errors.add(errorLabel(status.preparationError))

  let line: string
  if (submitting) line = '正在提交升级'
  else if (error) line = running ? '暂时无法读取升级进度' : '更新操作失败'
  else if (status.sharedInstall) line = '跟随 Hub 更新'
  else if (!status.supported) line = UPDATE_REASONS[status.reason ?? ''] ?? '不支持一键升级'
  else if (running) line = phaseLabel(job?.phase)
  else if (checking) line = '正在检查更新'
  else if (failed) line = job?.status === 'rolled_back' ? '已回滚' : '升级失败'
  else if (status.preparation === 'preparing') line = '正在后台准备更新'
  else if (status.preparation === 'retrying') line = '等待重试'
  else if (status.preparation === 'ready') line = '更新包已就绪'
  else if (status.latestFromCache && status.updateAvailable && latest) line = '可更新 · 缓存'
  else if (status.feedError === 'update_not_configured') line = '未配置更新源'
  else if (status.feedError) line = '无法检查更新'
  else if (status.updateAvailable && latest) line = '可更新'
  else line = '已是最新'

  return (
    <div>
      <InfoRow
        label={label}
        value={
          <span
            className={
              failed || error || (errors.size && !status.latestFromCache)
                ? 'text-destructive'
                : status.updateAvailable
                  ? 'text-primary'
                  : ''
            }
          >
            {line}
          </span>
        }
        action={
          retry ||
          (status.supported &&
            !status.sharedInstall &&
            (running || submitting || checking ? (
              <LoaderCircle
                aria-label={submitting ? '正在提交升级' : checking ? '正在检查更新' : '升级中'}
                className="size-4 shrink-0 animate-spin text-muted-foreground"
              />
            ) : status.updateAvailable && selection && release ? (
              <Hint content={`升级到 ${latest}`}>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="tap size-11 text-primary"
                  disabled={loading}
                  onClick={() => onUpgrade(selection, release)}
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
              disabled={loading || running || submitting}
              value={status.channel}
              onChange={(event) => onChannel(event.target.value as UpdateChannel)}
            >
              <option value="stable">正式版</option>
              <option value="latest">最新开发版</option>
            </select>
          </div>
        )}
        <Detail label="更新状态">{line}</Detail>
        {latest && <Detail label={status.latestFromCache ? '缓存版本' : '可用版本'}>{latest}</Detail>}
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
        {(!status.supported || status.preparationError === 'update_build_tools_missing') &&
          !status.sharedInstall &&
          status.manualCommand && (
            <div className="flex items-start gap-2 rounded-xl bg-secondary p-3">
              <code className="min-w-0 flex-1 break-all text-xs">{status.manualCommand}</code>
              <CopyButton getText={() => status.manualCommand ?? ''} label="复制更新命令" />
            </div>
          )}
      </InfoRow>
      {(status.updateAvailable || preparationPending(status)) && (
        <UpdateReleaseLink release={release} className="mx-4 mb-2 min-h-7" />
      )}
    </div>
  )
}

/**
 * Agent runtime packs: the model processes' binaries, separate from this app's
 * release. Installing one is a background npm job on the executor, so this row
 * polls while `updating` is true instead of holding a request open.
 */
function AgentsSection({ runnerName }: { runnerName: string }) {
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

function Section({
  section,
  action,
  children,
  enabled = true,
}: {
  section: SettingsSectionId
  action?: React.ReactNode
  children: React.ReactNode
  enabled?: boolean
}) {
  const desktop = useDesktopSettings()
  if (!enabled) return null
  if (desktop)
    return (
      <DesktopSettingsSection section={section} action={action}>
        {children}
      </DesktopSettingsSection>
    )

  return (
    <MobileSettingsSection section={section} action={action}>
      {children}
    </MobileSettingsSection>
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
