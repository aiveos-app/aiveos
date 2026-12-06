import type { ComponentType } from 'react'
import { useSyncExternalStore } from 'react'
import type { RunnerInfo, UpdateChannel } from '@aiveos/protocol'
import { runnerPath } from './runner'
import type { RunnerInstallPlatform } from './runnerInstall'

export interface RunnerSocket {
  readonly readyState: number
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  onerror: ((event: Event) => void) | null
  send(message: string): void
  close(): void
}

export interface WorkbenchRunnerSnapshot {
  default: string
  data: RunnerInfo[]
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
  preferUnifiedWorkbench?: boolean
  hubUpdates?: boolean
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
    request(scope: string, path: string, init: RequestInit): Promise<Response>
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
  namespace = value
  runtime.onSessionChange?.(value)
}

export function mediaUrl(scope: string, path: string) {
  return runtime.transport?.mediaUrl(scope, path) ?? runnerPath(path, scope)
}

export function openRunnerSocket(scope: string, path: string): RunnerSocket {
  if (runtime.transport) return runtime.transport.openSocket(scope, path)
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return new WebSocket(`${protocol}//${location.host}${runnerPath(path, scope)}`)
}

const subscribeEmpty = () => () => {}
const emptyRevision = () => 0
const selfHostedLabel = () => '自建 Hub'

export function useRunnerConnectionLabel() {
  const transport = runtime.transport
  useSyncExternalStore(
    transport?.subscribeConnections ?? subscribeEmpty,
    transport?.connectionRevision ?? emptyRevision,
    emptyRevision,
  )
  return transport?.connectionLabel ?? selfHostedLabel
}
