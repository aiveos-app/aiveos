import type { ReactNode } from 'react'
import {
  DesktopSettingsSection,
  type SettingsSectionId,
  settingsSections,
  useDesktopSettings,
} from '../../components/desktop/DesktopSettingsLayout'
import { MobileSettingsSection } from '../../components/MobileSettingsLayout'
import type { ConnectionState } from '../../lib/ws'

export const CONN_TEXT: Record<ConnectionState, { label: string; tone: string }> = {
  open: { label: '已连接', tone: 'text-success' },
  connecting: { label: '连接中…', tone: 'text-warning' },
  closed: { label: '未连接', tone: 'text-destructive' },
}

/**
 * The command that fixes "not logged in", per provider.
 */
export const LOGIN_COMMAND: Record<string, string> = {
  codex: 'codex login',
  claude: 'claude',
  opencode: 'opencode auth login',
}

export const LOGIN_FOLLOW_UP: Record<string, string> = {
  claude:
    '并在其中完成登录；若走内网代理或网关，改在服务器上配置它的 ~/.claude/settings.json（ANTHROPIC_BASE_URL 与凭据）',
  opencode: '并按提示选择要接入的模型提供方；AiveOS 也可以直接使用无需凭据的免费模型',
}

export function settingsSectionId(value: string | null): SettingsSectionId | null {
  return value && Object.hasOwn(settingsSections, value) ? (value as SettingsSectionId) : null
}

export function readDesktopSettingsSection(key: string): SettingsSectionId | null {
  try {
    return settingsSectionId(sessionStorage.getItem(key))
  } catch {
    return null
  }
}

export function saveDesktopSettingsSection(key: string, section: SettingsSectionId) {
  try {
    sessionStorage.setItem(key, section)
  } catch {
    // Settings can still be navigated if the browser disables storage.
  }
}

export function Section({
  section,
  action,
  children,
  enabled = true,
}: {
  section: SettingsSectionId
  action?: ReactNode
  children: ReactNode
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

export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <div className="text-[11px] text-muted-foreground/70">{label}</div>
      <div className="text-foreground/80">{children}</div>
    </div>
  )
}
