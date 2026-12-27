/** App updates, account quota, models, projects, health, runners, and port preview DTOs. */
import type { ProviderId } from '../primitives.js'

// ------------------------------------------------------------ app updates

export type UpdateScope = 'hub' | 'runner' | 'standalone'
export type UpdateManager = 'pm2' | 'docker' | 'nssm' | 'unknown'
export type UpdateChannel = 'stable' | 'latest'
export type UpdateStatusName = 'queued' | 'running' | 'succeeded' | 'failed' | 'rolled_back'
export type UpdatePhase =
  | 'queued'
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'installing'
  | 'building'
  | 'restarting'
  | 'healthcheck'
  | 'done'
  | 'rolling_back'
  | 'rolled_back'
  | 'failed'

export interface UpdateCurrentInfo {
  serverVersion: string
  webVersion: string | null
  commit: string | null
  dirty: boolean
  channel: UpdateChannel
}

export interface UpdateTargetInfo {
  serverVersion: string
  webVersion: string
  commit: string | null
  channel: UpdateChannel
  tag: string
  file: string
  sha256: string
  bytes: number
}

export interface UpdateReleaseInfo {
  serverVersion: string
  webVersion: string
  commit: string | null
  channel: UpdateChannel
  tag: string
  createdAt: string | null
  /** The tagged release page or the source commit of a rolling development build. */
  detailsUrl?: string
  artifact: {
    file: string
    sha256: string
    bytes: number
  }
}

export interface UpdateJob {
  format: 1
  id: string
  scope: UpdateScope
  role: 'hub' | 'runner'
  status: UpdateStatusName
  phase: UpdatePhase
  target: UpdateTargetInfo
  current: UpdateCurrentInfo
  workerPid: number | null
  startedAt: number
  updatedAt: number
  finishedAt: number | null
  error: string | null
}

export interface UpdateStatus {
  scope: UpdateScope
  role: 'hub' | 'runner'
  /** The Hub's default runner: it ships with the Hub and must not update alone. */
  sharedInstall: boolean
  supported: boolean
  manager: UpdateManager
  reason: string | null
  manualCommand: string | null
  current: UpdateCurrentInfo
  /** Channel currently being checked. It can differ from the installed channel. */
  channel: UpdateChannel
  latest: UpdateReleaseInfo | null
  latestFromCache?: boolean
  /** Only a ready candidate is actionable on managers that prepare updates. */
  preparation?: 'preparing' | 'retrying' | 'ready'
  preparationError?: string
  updateAvailable: boolean
  checking: boolean
  feedError: string | null
  job: UpdateJob | null
  logTail: string | null
  /** Active AiveOS turns or approvals on the execution service. Absent on older servers. */
  activeTasks?: boolean
}

export interface UpdateSelection {
  channel: UpdateChannel
  commit: string
  tag: string
  /** Start only if the execution service still reports no active tasks. */
  requireIdle?: boolean
}

// ------------------------------------------------------------ quota & models

export interface AccountQuota {
  /** Unix milliseconds, including resetsAt. */
  updatedAt: number
  source?: string
  expiresAt?: number
  details?: string[]
  windows: {
    remaining: number
    minutes?: number
    resetsAt?: number
    label?: string
    group?: string
    models?: string[]
    detail?: string
  }[]
  stale?: boolean
}

export interface ModelInfo {
  id: string
  displayName: string
  /** Reasoning effort levels this model advertises, cheapest first. */
  efforts?: string[]
  /** The provider's default effort when a turn does not override it. */
  defaultEffort?: string
  /** Maximum context window reported by the provider, in tokens. */
  contextWindow?: number
}

// ------------------------------------------------------------ projects & health

/** A workspace root the agent may operate in. */
export interface Project {
  id: string
  name: string
  path: string
  isGitRepo: boolean
  gitBranch?: string | null
}

/** A Runner-local display name for a project or session working directory. */
export interface ProjectName {
  path: string
  name: string
}

export interface BuildInfo {
  version: string
  /** Short commit the build came from, when the build could see a git repo. */
  commit: string | null
  /** True when the tree had uncommitted changes — the commit alone then lies. */
  dirty: boolean
  builtAt: number | null
}

export interface HealthResponse {
  ok: true
  uptime: number
  build: BuildInfo
  buildOnDisk: BuildInfo | null
  providers: { id: ProviderId; ready: boolean | null }[]
  roots: string[]
  terminal: { enabled: boolean; reason?: string }
}

// --------------------------------------------------------------- runners

export interface RunnerInfo {
  workbenchP2p?: boolean
  /** Existing direct peers authorized for this login while the Runner control link is offline. */
  offlinePeerIds?: string[]
  id: string
  name: string
  online: boolean
  lastSeen: number | null
  managed?: boolean
  /** Older Hubs omit this field. */
  workbenchEnabled?: boolean
}

export interface CreateRunnerRequest {
  name: string
}

export interface RenameRunnerRequest {
  name: string
}

export interface SetRunnerWorkbenchRequest {
  workbenchEnabled: boolean
}

/** The only response that ever carries a plaintext token; it is not stored. */
export interface RunnerTokenResponse {
  id: string
  name: string
  token: string
}

// --------------------------------------------------------------- port preview

export interface PreviewPortInfo {
  port: number
  address: string
  pid?: number
  process?: string
}

export interface PreviewPortsResponse {
  data: PreviewPortInfo[]
}
