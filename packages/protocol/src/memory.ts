export type MemorySignalKind =
  | 'correction'
  | 'decision'
  | 'test_result'
  | 'failure'
  | 'compaction'
  | 'user_prompt'
  | 'tool_activity'
  | 'assistant_reply'
  | 'turn_status'
  | 'lesson_recall'

export type MemoryEnvironment = { os?: string; language?: string; package_manager?: string }

export interface MemorySignal {
  provider: string
  session: string
  turn: string
  item: string
  cwd: string
  kind: MemorySignalKind
  summary: string
  exitCode?: number
  exactTestCommand?: string
  operation?: {
    tool: 'shell' | 'files' | 'mcp' | 'tool' | 'web'
    action: string
    status: 'done' | 'failed' | 'declined'
  }
  environment?: MemoryEnvironment
  occurredAt?: number
  historical?: boolean
  lessonReferences?: { memoryId: string; version: number }[]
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
