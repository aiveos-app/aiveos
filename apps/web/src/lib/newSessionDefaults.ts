import type { ApprovalPolicy, ProviderId, SandboxMode } from '@aiveos/protocol'
import type { PermissionCard } from './permission'
import { workbenchNamespace } from './runtime'

type Defaults = { model: string; card: PermissionCard; sandbox: SandboxMode; approvalPolicy: ApprovalPolicy }

function key(scope: string, provider?: ProviderId) {
  return 'aiveos.newSession.' + JSON.stringify([workbenchNamespace(), scope, provider])
}

export function lastSessionProvider(scope: string) {
  try {
    return localStorage.getItem(key(scope))
  } catch {
    return null
  }
}

export function newSessionDefaults(scope: string, provider: ProviderId): Partial<Defaults> {
  try {
    const saved = JSON.parse(localStorage.getItem(key(scope, provider)) ?? 'null')
    if (saved && typeof saved.model === 'string') return saved
  } catch {
    // Missing or unreadable browser preferences fall back to the provider defaults.
  }
  return {}
}

export function saveSessionDefaults(scope: string, provider: ProviderId, settings: Defaults) {
  try {
    localStorage.setItem(key(scope, provider), JSON.stringify(settings))
    localStorage.setItem(key(scope), provider)
  } catch {
    // Storage restrictions must not turn successful creation into an error.
  }
}
