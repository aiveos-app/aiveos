export type MemorySignalKind = 'correction' | 'decision' | 'test_result' | 'failure' | 'compaction'

export interface MemorySignal {
  provider: string
  session: string
  turn: string
  item: string
  cwd: string
  kind: MemorySignalKind
  summary: string
  exitCode?: number
}

export interface MemoryProject {
  id: string
  name: string
}

export interface MemoryBinding {
  project_id: string
  runner_id: string
  provider_id: string
  cwd: string
  confirmed: boolean
}

export interface MemoryDirectory {
  id: string
  runner_id: string
  project_id: string
  cwd: string
  enabled: boolean
  providers: { provider_id: string; project_id: string }[]
}

export interface MemoryImportRequest {
  runner: string
  provider: string
  session: string
  project: string
  confirm: true
  pages: number
}

export interface MemoryImportResult {
  queued: number
  pages: number
  truncated: boolean
}
