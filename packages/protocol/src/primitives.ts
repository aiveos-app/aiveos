/** Shared primitive protocol types with zero internal dependencies. */

export type ProviderId = string // 'codex' | 'claude' | ...

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

/**
 * The union includes provider-specific modes. Each provider validates the
 * selections it can apply.
 */
export type ApprovalPolicy = 'untrusted' | 'on-request' | 'never' | 'auto' | 'accept-edits' | 'plan'
