import type { ComponentType } from 'react'
import { useSyncExternalStore } from 'react'
import type { AgentEvent, RunnerInfo, UpdateChannel } from '@aiveos/protocol'
import { runnerPath } from './runner'
import type { RunnerInstallPlatform } from './runnerInstall'

export interface RunnerSocket {
  readonly readyState: number
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  onerror: ((event: Event) => void) | null
  send(message: string): void
  close(): void
  onStall?(): void
}

export interface WorkbenchRunnerSnapshot {
  default: string
  data: RunnerInfo[]
}

export interface SpeechHostProvider {
  supported(): boolean
  start(
    onText: (text: string, isFinal: boolean) => void,
    onError: (message: string) => void,
    lang?: string,
  ): { stop(): void }
}

export interface DownloadHostTarget {
  url?: string
  blob?: Blob
  filename: string
}

export interface WorkbenchRuntime {
  Login?: ComponentType<{ onSuccess: () => void }>
  Setup?: ComponentType<{
    initialRunners: WorkbenchRunnerSnapshot
    onContinue: (runners: WorkbenchRunnerSnapshot) => void
    onLogout: () => void
  }>
  SecuritySettings?: ComponentType
  verifySession?: () => Promise<string>
  onSessionChange?: (namespace: string) => void
  historyMode?: 'browser' | 'hash'
  serverLabel?: string
  onSwitchServer?: () => void
  onGlobalEvent?: (scope: string, event: AgentEvent) => void
  onHaptic?: (kind: 'light' | 'medium' | 'success' | 'warning') => void
  speech?: SpeechHostProvider
  download?: (target: DownloadHostTarget) => Promise<void> | void
  preferUnifiedWorkbench?: boolean
  hubUpdates?: boolean
  memoryCenter?: boolean
  secureMemosOnly?: boolean
  nativeNotifications?: boolean
  offlineMessage?: string
  revokeSessionsMessage?: string
  runnerInstallation?: {
    addressLabel: string
    credentialNote: string
    command(options: {
      platform: RunnerInstallPlatform
      hubAddress: string
      credential: string
      channel: UpdateChannel
    }): string
  }
  transport?: {
    handlesAllRequests?: boolean
    request(scope: string, path: string, init: RequestInit, management?: boolean): Promise<Response>
    hasLeasedPeer?(scope: string): boolean
    syncRunners?(runners: RunnerInfo[] | undefined): void
    setRunnerWorkbenchEnabled?(scope: string, enabled: boolean): void
    uploadChunkFallback?: 'http' | 'json'
    trySendOnUploadPeer?<T>(
      scope: string,
      send: (peer: RTCPeerConnection, disconnected: AbortSignal) => Promise<T> | undefined,
    ): Promise<T> | undefined
    openSocket(scope: string, path: string): RunnerSocket
    mediaUrl(scope: string, path: string): string
    subscribeConnections(observer: () => void): () => void
    connectionRevision(): number
    connectionLabel(scope: string): string | undefined
  }
}

let runtime: WorkbenchRuntime = {}
let namespace = ''
const namespaceListeners = new Set<() => void>()

export function subscribeWorkbenchNamespace(listener: () => void) {
  namespaceListeners.add(listener)
  return () => namespaceListeners.delete(listener)
}

const logoutCleanups = new Set<() => void>()

export function registerLogoutCleanup(fn: () => void): () => void {
  logoutCleanups.add(fn)
  return () => {
    logoutCleanups.delete(fn)
  }
}

export function runLogoutCleanups(): void {
  for (const fn of logoutCleanups) {
    try {
      fn()
    } catch {
      // Logout cleanup must proceed across all registered modules.
    }
  }
}
const runnerRequests = new Map<string, AbortController>()
let unavailableRunners = new Set<string>()
let knownRunners = new Set<string>()
const disabledRunnerSignal = AbortSignal.abort(new DOMException('Runner is disabled in the workbench', 'AbortError'))

export function isRunnerWorkbenchEnabled(scope: string): boolean {
  return !unavailableRunners.has(scope)
}

export function runnerWorkbenchSignal(scope: string): AbortSignal | undefined {
  if (!scope) return undefined
  if (unavailableRunners.has(scope)) return disabledRunnerSignal
  let controller = runnerRequests.get(scope)
  if (!controller) {
    controller = new AbortController()
    runnerRequests.set(scope, controller)
  }
  return controller.signal
}

export function syncRunnerWorkbench(runners: RunnerInfo[] | undefined) {
  const previous = unavailableRunners
  const current = new Set(runners?.map((runner) => runner.id))
  unavailableRunners = new Set(
    runners?.filter((runner) => runner.workbenchEnabled === false).map((runner) => runner.id),
  )
  if (runners) {
    for (const scope of [...previous, ...knownRunners]) {
      if (!current.has(scope)) unavailableRunners.add(scope)
    }
  } else {
    for (const controller of runnerRequests.values()) controller.abort()
    runnerRequests.clear()
  }
  knownRunners = current
  for (const scope of unavailableRunners) {
    if (previous.has(scope)) continue
    runnerRequests.get(scope)?.abort(disabledRunnerSignal.reason)
    runnerRequests.delete(scope)
    runtime.transport?.setRunnerWorkbenchEnabled?.(scope, false)
  }
  for (const scope of previous) {
    if (!unavailableRunners.has(scope)) runtime.transport?.setRunnerWorkbenchEnabled?.(scope, true)
  }
  runtime.transport?.syncRunners?.(runners)
}

export function configureWorkbench(options: WorkbenchRuntime) {
  runtime = options
}

export function workbenchRuntime() {
  return runtime
}

export function workbenchNamespace() {
  return namespace
}

export function setWorkbenchNamespace(value: string) {
  if (value === namespace) return
  for (const listener of namespaceListeners) listener()
  namespace = value
  runtime.onSessionChange?.(value)
}

export function mediaUrl(scope: string, path: string) {
  return runtime.transport?.mediaUrl(scope, path) ?? runnerPath(path, scope)
}

export function openRunnerSocket(scope: string, path: string): RunnerSocket | undefined {
  const signal = runnerWorkbenchSignal(scope)
  if (signal?.aborted) return undefined
  const connection = runtime.transport ? runtime.transport.openSocket(scope, path) : openRunnerWebSocket(scope, path)
  const socket: RunnerSocket = {
    get readyState() {
      return connection.readyState
    },
    onclose: null,
    onmessage: null,
    onerror: null,
    send(message) {
      if (!signal?.aborted) connection.send(message)
    },
    onStall() {
      if ('onStall' in connection) connection.onStall?.()
    },
    close() {
      signal?.removeEventListener('abort', close)
      connection.close()
    },
  }
  const close = () => socket.close()
  connection.onclose = (event) => {
    signal?.removeEventListener('abort', close)
    socket.onclose?.(event)
  }
  connection.onmessage = (event) => {
    if (!signal?.aborted) socket.onmessage?.(event)
  }
  connection.onerror = (event) => socket.onerror?.(event)
  signal?.addEventListener('abort', close, { once: true })
  return socket
}

export function openRunnerWebSocket(scope: string, path: string) {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return new WebSocket(`${protocol}//${location.host}${runnerPath(path, scope)}`)
}

const subscribeEmpty = () => () => {}
const emptyRevision = () => 0
const selfHostedLabel = () => '自建 Hub'

export function useRunnerConnectionRevision() {
  const transport = runtime.transport
  return useSyncExternalStore(
    transport?.subscribeConnections ?? subscribeEmpty,
    transport?.connectionRevision ?? emptyRevision,
    emptyRevision,
  )
}

export function useRunnerConnectionLabel() {
  useRunnerConnectionRevision()
  return runtime.transport?.connectionLabel ?? selfHostedLabel
}
