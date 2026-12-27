import type { AuthSessionVia, HealthResponse } from '@aiveos/protocol'
import { lazy, Suspense, useEffect, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import DirectoryPickerSheet from '../components/DirectoryPickerSheet'
import DesktopSettingsLayout, { type SettingsSectionId } from '../components/desktop/DesktopSettingsLayout'
import MobileSettingsLayout from '../components/MobileSettingsLayout'
import NotificationSettingsSection from '../components/NotificationSettingsSection'
import RunnerConnectionStatus from '../components/RunnerConnectionStatus'
import RunnerInstallSheet from '../components/RunnerInstallSheet'
import Sheet, { SheetPresentation } from '../components/Sheet'
import { Button } from '../components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select'
import { ApiError, useRunnerApi } from '../lib/api'
import type { SettingsRunnerTarget } from '../lib/pageContracts'
import { pathAfterScope } from '../lib/runner'
import { useRunnerId } from '../lib/runnerScope'
import { useRunnerSnapshot } from '../lib/runnerSnapshot'
import { useRunnerConnectionLabel, workbenchNamespace, workbenchRuntime } from '../lib/runtime'
import { useWorkspaceStore } from '../lib/workspace'
import { type ConnectionState, useRunnerSocket } from '../lib/ws'
import { AgentsSection } from './settings/AgentsSection'
import { readDesktopSettingsSection, Section, saveDesktopSettingsSection, settingsSectionId } from './settings/common'
import { RunnerAdminSheets, type RunnerInstall, RunnersSection } from './settings/RunnersSection'
import {
  AboutSection,
  SecuritySection,
  SystemInfoSection,
  WorkbenchSection,
  WorkspaceSection,
} from './settings/SettingsSections'
import { SystemUpdateSection } from './settings/SystemUpdateSection'
import { useRunnerAdmin } from './settings/useRunnerAdmin'

const MemoryCenter = lazy(() => import('../components/MemoryCenter'))

export type { SettingsRunnerTarget } from '../lib/pageContracts'

interface SettingsProps {
  onLogout: () => void
  embedded?: boolean
  target?: SettingsRunnerTarget
  runnersOnly?: boolean
  onBack?: () => void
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
  const [runnerSelectOpen, setRunnerSelectOpen] = useState(false)
  const runnerAdmin = useRunnerAdmin({
    runnerId,
    hasTarget: Boolean(target),
    onRunnerRemoved: target?.onRunnerRemoved,
    setRunnerInstall,
  })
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
    if (mobileSection !== 'runners') runnerAdmin.setRunnerSheet(null)
  }, [embedded, mobileSection, runnerAdmin.setRunnerSheet])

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
      .catch(() => {})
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
        if (!cancelled) setHealth(h)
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

  async function logout() {
    setBusy(true)
    try {
      await api.logout()
    } finally {
      setBusy(false)
      onLogout()
    }
  }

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

      <WorkspaceSection
        enabled={canUseRunner && showSection('workspace')}
        embedded={embedded}
        projects={projects}
        defaultCwd={defaultCwd}
        mountedAccess={mountedAccess}
        loading={workspaceLoading}
        error={workspaceError}
        onPickDirectory={() => setPickingDirectory(true)}
        onRetryLoad={() => void loadWorkspace()}
      />

      {(target || hub) && showSection('runners') && (
        <RunnersSection
          embedded={embedded}
          runners={runners}
          connectionLabel={connectionLabel}
          onOpenCreate={runnerAdmin.openCreate}
          onOpenMenu={runnerAdmin.openMenu}
        />
      )}

      <Section section="notifications" enabled={showSection('notifications')}>
        <NotificationSettingsSection embedded={embedded} />
      </Section>

      <SystemInfoSection
        enabled={canUseRunner && showSection('system')}
        embedded={embedded}
        conn={conn}
        serverLabel={serverLabel}
        onSwitchServer={onSwitchServer}
        selectedRunnerName={selectedRunner?.name}
        sessionVia={sessionVia}
        health={health}
        healthError={healthError}
        onRetryHealth={() => setHealthAttempt((attempt) => attempt + 1)}
      />

      <SecuritySection
        enabled={showSection('security')}
        active={section === 'security'}
        embedded={embedded}
        SecuritySettings={SecuritySettings}
        sessionVia={sessionVia}
        busy={busy}
        onLogout={() => void logout()}
        onOpenLogoutAll={() => {
          setLogoutAllError(null)
          setLogoutAllOpen(true)
        }}
      />

      <AboutSection enabled={showSection('about')} embedded={embedded} />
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

        {showSection('runners') && (
          <RunnerAdminSheets
            sheet={runnerAdmin.runnerSheet}
            runnerName={runnerAdmin.runnerName}
            busy={runnerAdmin.runnerBusy}
            error={runnerAdmin.runnerSheetError}
            onNameChange={runnerAdmin.setRunnerName}
            onClose={runnerAdmin.closeRunnerSheet}
            onSelectAction={runnerAdmin.setRunnerSheet}
            onCreate={() => void runnerAdmin.createRunner()}
            onRotate={(runner) => void runnerAdmin.rotateRunnerToken(runner)}
            onDelete={(runner) => void runnerAdmin.deleteRunner(runner)}
          />
        )}

        {runnerInstall && <RunnerInstallSheet {...runnerInstall} onClose={() => setRunnerInstall(undefined)} />}
      </div>
    </SheetPresentation>
  )
}
