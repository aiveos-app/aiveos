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

export interface MemoChecklistStats {
  total: number
  checked: number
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
  version: number
  syncSeq: number
  deletedAt?: number | null
  createdAt: number
  updatedAt: number
}

/** Lightweight projection returned by list/sync endpoints (no 64KB full body). */
export interface MemoSummary {
  id: string
  target: MemoTarget
  targetKey: string
  targetSnapshot?: MemoTargetSnapshot
  title: string
  explicitTitle?: string
  snippet: string
  checklist: MemoChecklistStats
  tags: string[]
  pinned: boolean
  done: boolean
  version: number
  syncSeq: number
  deletedAt?: number | null
  createdAt: number
  updatedAt: number
}

export interface MemoIndexEntry {
  total: number
  open: number
}

export type MemoVaultState = 'uninitialized' | 'locked' | 'unlocked'

export interface MemoVaultPolicy {
  encryption?: 'e2ee'
  /** Remote HTTP may use the compatible client cipher after explicit risk acknowledgement. */
  httpCompat?: boolean
  blocked?: 'secure_context_required' | 'untrusted_origin'
}

export interface MemoVaultStatus extends MemoVaultPolicy {
  state: MemoVaultState
  initialized: boolean
  locked: boolean
  hasRecoveryKey: boolean
  trashedCount: number
  vaultEpoch?: string
}

export interface MemoIndexResponse {
  byTargetKey: Record<string, MemoIndexEntry>
  total: number
  open: number
  trashed: number
  latestSeq: number
  vault: MemoVaultPolicy & {
    state: MemoVaultState
    initialized: boolean
    locked: boolean
    hasRecoveryKey: boolean
    vaultEpoch?: string
    /** Ephemeral IndexedDB key. With E2EE the client populates this locally, never over the wire. */
    cacheKey?: string
  }
}

/** Version 1 fixes Argon2id (64 MiB, t=3, p=4), AES-256-GCM and ECDSA P-256. */
export interface MemoEnvelope {
  v: 1
  vaultId: string
  publicKey: string
  salt: string
  passWrap: string
  recoveryWrap: string
}

export interface MemoChallenge {
  nonce: string
  envelope: MemoEnvelope | null
}

export interface MemoProof {
  nonce: string
  signature: string
  next?: MemoEnvelope
}

export interface SealedMemoChange {
  id: string
  version: number
  syncSeq: number
  deletedAt: number | null
  summary: string | null
}

export interface SealedMemoWrite {
  id: string
  version: number
  summary: string
  body: string
}

export interface SealedMemoRow extends SealedMemoWrite {
  syncSeq: number
  deletedAt: number | null
}

export interface SealedMemoSync {
  changes: SealedMemoChange[]
  latestSeq: number
  hasMore: boolean
  vaultEpoch: string
}

export interface MemoSyncResponse {
  latestSeq: number
  vaultEpoch: string
  upserts: MemoSummary[]
  deletedIds: string[]
  hasMore: boolean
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
  expectedVersion?: number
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
  trashed?: boolean
  summary?: boolean
  limit?: number
  offset?: number
}

export interface ListMemosResponse {
  data: MemoItem[]
  total: number
}

export interface ListMemoSummariesResponse {
  data: MemoSummary[]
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

export interface SetupMemoVaultRequest {
  passphrase: string
}

export interface SetupMemoVaultResponse {
  status: MemoVaultStatus
  recoveryKey: string
}

export interface UnlockMemoVaultRequest {
  passphrase: string
}

export interface ChangeMemoPassphraseRequest {
  currentPassphrase: string
  newPassphrase: string
}

export interface RecoverMemoVaultRequest {
  recoveryKey: string
  newPassphrase: string
}

export interface MemoExportBundle {
  format: 'aiveos-memos-v1'
  exportedAt: number
  memos: MemoItem[]
}

export interface ImportMemosRequest {
  memos: Array<Partial<MemoItem>>
}

export interface ImportMemosResponse {
  imported: number
  skipped: number
}

export type MemoPassphraseIssue =
  | 'too_short'
  | 'too_long'
  | 'common_weak'
  | 'too_repetitive'
  | 'sequential_pattern'
  | 'needs_variety'

export interface MemoPassphraseCheck {
  ok: boolean
  score: 0 | 1 | 2 | 3
  issue?: MemoPassphraseIssue
}

export {
  deriveMemoTitle,
  evaluateMemoPassphrase,
  extractMemoTags,
  memoChecklistStats,
  memoTargetKey,
  normalizeMemoPath,
  summarizeMemo,
  toggleMarkdownTaskLine,
} from './memoHelpers.mjs'
