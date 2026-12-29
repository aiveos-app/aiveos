export type MemoTargetType = 'runner' | 'project' | 'session' | 'global'

export type MemoTarget =
  | { type: 'runner'; runnerId: string }
  | { type: 'project'; runnerId: string; projectPath: string }
  | { type: 'session'; runnerId: string; sessionId: string }
  | { type: 'global' }

export interface MemoTargetSnapshot {
  runnerName?: string
  projectName?: string
  projectPath?: string
  sessionTitle?: string
}

export interface MemoItem {
  id: string
  target: MemoTarget
  targetKey: string
  targetSnapshot?: MemoTargetSnapshot
  title?: string
  content: string
  tags: string[]
  pinned: boolean
  done: boolean
  createdAt: number
  updatedAt: number
}

export interface MemoIndexEntry {
  total: number
  open: number
}

export interface MemoIndexResponse {
  byTargetKey: Record<string, MemoIndexEntry>
  total: number
  open: number
}

export interface CreateMemoRequest {
  target: MemoTarget
  targetSnapshot?: MemoTargetSnapshot
  title?: string
  content: string
  pinned?: boolean
  done?: boolean
}

export interface UpdateMemoRequest {
  target?: MemoTarget
  targetSnapshot?: MemoTargetSnapshot
  title?: string | null
  content?: string
  pinned?: boolean
  done?: boolean
}

export interface ListMemosQuery {
  type?: MemoTargetType
  runnerId?: string
  projectPath?: string
  sessionId?: string
  targetKey?: string
  tag?: string
  q?: string
  pinned?: boolean
  done?: boolean
  limit?: number
  offset?: number
}

export interface ListMemosResponse {
  data: MemoItem[]
  total: number
}

export interface CascadeMemosQuery {
  runnerId: string
  projectPath?: string
  sessionId?: string
}

export interface CascadeMemosResponse {
  session: MemoItem[]
  project: MemoItem[]
  runner: MemoItem[]
}

export interface MemoChecklistStats {
  total: number
  checked: number
}

export {
  deriveMemoTitle,
  extractMemoTags,
  memoChecklistStats,
  memoTargetKey,
  normalizeMemoPath,
  toggleMarkdownTaskLine,
} from './memoHelpers.mjs'
