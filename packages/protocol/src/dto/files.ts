/** Workspace files, Git, worktree, and search DTOs. */

export interface FileEntry {
  name: string
  path: string
  type: 'file' | 'directory'
  size?: number
}

export interface FileContent {
  path: string
  text: string
  truncated: boolean
  bytes: number
  /** Short digest of the decoded bytes for optimistic-concurrency save checks. */
  rev?: string
}

// ------------------------------------------------------------ git & worktree

export interface GitFileStatus {
  /** Path relative to the Git repository root, POSIX slashes. */
  path: string
  /** Original relative path when renamed or copied. */
  origPath?: string
  /** Absolute path on the runner filesystem. */
  fullPath: string
  /** Single-character index (staged) status from `git status --porcelain=v1`. */
  index: string
  /** Single-character working-tree (unstaged) status from `git status --porcelain=v1`. */
  working: string
  untracked: boolean
  staged: boolean
  unstaged: boolean
}

export interface GitStatusResponse {
  isRepo: boolean
  repoRoot: string
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  /** Optional for runners predating the staged-content check. */
  stagedRevision?: string
  files: GitFileStatus[]
}

export interface GitBranchesResponse {
  current: string | null
  branches: string[]
}

export interface GitCommitResult {
  hash: string
  summary: string
}

export interface GitCommitRef {
  name: string
  kind: 'head' | 'branch' | 'remote' | 'tag'
}

export interface GitLogCommit {
  hash: string
  shortHash: string
  parents: string[]
  subject: string
  author: string
  email?: string
  committedAt: number
  refs: GitCommitRef[]
}

export interface GitLogResponse {
  isRepo: boolean
  repoRoot: string
  commits: GitLogCommit[]
  hasMore: boolean
}

export interface GitCommitFileChange {
  path: string
  origPath?: string
  status: string
}

export interface GitCommitDiffResponse {
  repoRoot: string
  hash: string
  subject: string
  body?: string
  author: string
  committedAt: number
  files: GitCommitFileChange[]
  diff: string
}

export interface GitWorktree {
  path: string
  head: string
  branch: string | null
  detached: boolean
  bare: boolean
  main: boolean
}

export interface GitWorktreesResponse {
  repoRoot: string
  worktrees: GitWorktree[]
}

// ------------------------------------------------------------ workspace search

export interface FileFindEntry {
  /** Absolute path on the runner filesystem. */
  path: string
  /** Path relative to the searched root, POSIX slashes. */
  relativePath: string
  name: string
}

export interface FileFindResponse {
  root: string
  data: FileFindEntry[]
  truncated: boolean
}

export interface FileSearchMatch {
  /** Absolute path on the runner filesystem. */
  path: string
  /** Path relative to the searched root, POSIX slashes. */
  relativePath: string
  line: number
  column: number
  text: string
}

export interface FileSearchResponse {
  root: string
  data: FileSearchMatch[]
  truncated: boolean
}
