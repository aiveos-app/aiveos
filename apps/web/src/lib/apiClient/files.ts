import type {
  FileContent,
  FileEntry,
  FileFindResponse,
  FileSearchResponse,
  FileUploadCapabilities,
  FileUploadConflict,
  FileUploadPolicy,
  FileUploadRequest,
  FileUploadSource,
  FileUploadStatus,
  GitBranchesResponse,
  GitCommitDiffResponse,
  GitCommitResult,
  GitLogResponse,
  GitStatusResponse,
  GitWorktree,
  GitWorktreesResponse,
  PreviewPortsResponse,
} from '@aiveos/protocol'
import { qs, type RunnerRequestFn } from './http'

export function createFilesApi(request: RunnerRequestFn) {
  return {
    // ---- files ----
    files: (path?: string, hidden = false) =>
      request<{ data: FileEntry[]; path?: string }>(`/api/files${qs({ path, hidden })}`),
    fileLocations: () => request<{ data: string[] }>('/api/files/locations'),
    fileContent: (path: string) => request<FileContent>(`/api/files/content${qs({ path })}`),
    uploadCapabilities: () => request<FileUploadCapabilities>('/api/files/uploads/capabilities'),
    checkUploads: (directory: string, entries: FileUploadSource[]) =>
      request<{ conflicts: FileUploadConflict[] }>('/api/files/uploads/check', {
        method: 'POST',
        body: JSON.stringify({ directory, entries }),
      }),
    startUpload: (body: FileUploadRequest, signal?: AbortSignal) =>
      request<FileUploadStatus>('/api/files/uploads', { method: 'POST', body: JSON.stringify(body), signal }),
    uploadStatus: (id: string, signal?: AbortSignal) =>
      request<FileUploadStatus>('/api/files/uploads/' + id, { signal }),
    completeUpload: (id: string, policy: FileUploadPolicy, signal?: AbortSignal) =>
      request<FileUploadStatus>('/api/files/uploads/' + id + '/complete', {
        method: 'POST',
        body: JSON.stringify({ policy }),
        signal,
      }),
    cancelUpload: (id: string) => request<FileUploadStatus>('/api/files/uploads/' + id, { method: 'DELETE' }),
    openUploadPeer: (sdp: string, signal: AbortSignal) =>
      request<{ sdp: string }>('/api/files/uploads/peer', {
        method: 'POST',
        body: JSON.stringify({ sdp }),
        signal,
      }),
    uploadChunk: (id: string, offset: number, data: Blob, signal: AbortSignal) =>
      request<FileUploadStatus>('/api/files/uploads/' + id + '/chunk' + qs({ offset }), {
        method: 'PUT',
        body: data,
        headers: { 'Content-Type': 'application/octet-stream' },
        signal,
      }),
    uploadChunkJson: (id: string, offset: number, data: string, signal: AbortSignal) =>
      request<FileUploadStatus>('/api/files/uploads/' + id + '/chunk-json' + qs({ offset }), {
        method: 'PUT',
        body: JSON.stringify({ data }),
        signal,
      }),
    createFile: (directory: string, name: string, type: FileEntry['type']) =>
      request<FileEntry>('/api/files', {
        method: 'POST',
        body: JSON.stringify({ path: directory, name, type }),
      }),
    renameFile: (path: string, name: string, type: FileEntry['type'] = 'file') =>
      request<FileEntry>('/api/files', {
        method: 'PATCH',
        body: JSON.stringify({ path, name, type }),
      }),
    moveFile: (path: string, directory: string, type: FileEntry['type']) =>
      request<FileEntry>('/api/files', {
        method: 'PATCH',
        body: JSON.stringify({ path, directory, type }),
      }),
    deleteFile: (path: string, type: FileEntry['type'] = 'file') =>
      request<{ ok: true }>('/api/files', {
        method: 'DELETE',
        body: JSON.stringify({ path, confirmed: true, type }),
      }),
    /**
     * Save a file. `rev` is the digest of the text being replaced; the server
     * answers 409 `file_changed` if the file is no longer that revision, which
     * the editor resolves by re-reading rather than by overwriting.
     */
    saveFile: (path: string, text: string, rev?: string) =>
      request<FileContent>('/api/files/content', {
        method: 'PUT',
        body: JSON.stringify({ path, text, ...(rev ? { rev } : {}) }),
      }),
    fileDiff: (root?: string, path?: string) =>
      request<{ diff: string; repoRoot?: string }>(`/api/files/diff${qs({ root, path })}`),
    findFiles: (root: string, q = '', limit = 50, signal?: AbortSignal) =>
      request<FileFindResponse>(`/api/files/find${qs({ root, q, limit })}`, { signal }),
    searchFiles: (
      root: string,
      q: string,
      opts?: { caseSensitive?: boolean; regex?: boolean; limit?: number },
      signal?: AbortSignal,
    ) =>
      request<FileSearchResponse>(
        `/api/files/search${qs({
          root,
          q,
          caseSensitive: opts?.caseSensitive ? 'true' : undefined,
          regex: opts?.regex ? 'true' : undefined,
          limit: opts?.limit,
        })}`,
        { signal },
      ),
    gitStatus: (root?: string) => request<GitStatusResponse>(`/api/git/status${qs({ root })}`),
    gitDiff: (root?: string, path?: string, staged?: boolean) =>
      request<{ diff: string; repoRoot?: string }>(
        `/api/git/diff${qs({ root, path, staged: staged === undefined ? undefined : staged ? 'true' : 'false' })}`,
      ),
    gitLog: (root?: string, opts?: { limit?: number; skip?: number; all?: boolean }) =>
      request<GitLogResponse>(
        `/api/git/log${qs({
          root,
          limit: opts?.limit,
          skip: opts?.skip,
          all: opts?.all ? 'true' : undefined,
        })}`,
      ),
    gitCommitDiff: (root: string, hash: string, path?: string) =>
      request<GitCommitDiffResponse>(`/api/git/commit-diff${qs({ root, hash, path })}`),
    gitStageHunk: (root: string, path: string, hunk: string) =>
      request<{ ok: true }>('/api/git/stage-hunk', { method: 'POST', body: JSON.stringify({ root, path, hunk }) }),
    gitWorktreeTarget: (root: string, branch: string, path?: string) =>
      request<{ targetPath: string }>(`/api/git/worktree-target${qs({ root, branch, path })}`),
    gitStage: (root: string, paths?: string[], all?: boolean) =>
      request<{ ok: true }>('/api/git/stage', { method: 'POST', body: JSON.stringify({ root, paths, all }) }),
    gitUnstage: (root: string, paths?: string[], all?: boolean) =>
      request<{ ok: true }>('/api/git/unstage', { method: 'POST', body: JSON.stringify({ root, paths, all }) }),
    gitDiscard: (root: string, paths: string[]) =>
      request<{ ok: true }>('/api/git/discard', { method: 'POST', body: JSON.stringify({ root, paths }) }),
    gitCommit: (root: string, message: string, stagedRevision?: string) =>
      request<GitCommitResult>('/api/git/commit', {
        method: 'POST',
        body: JSON.stringify({ root, message, stagedRevision }),
      }),
    gitFetch: (root: string) =>
      request<{ ok: true; output: string }>('/api/git/fetch', { method: 'POST', body: JSON.stringify({ root }) }),
    gitPull: (root: string) =>
      request<{ ok: true; output: string }>('/api/git/pull', { method: 'POST', body: JSON.stringify({ root }) }),
    gitPush: (root: string) =>
      request<{ ok: true; output: string }>('/api/git/push', { method: 'POST', body: JSON.stringify({ root }) }),
    gitBranches: (root?: string) => request<GitBranchesResponse>(`/api/git/branches${qs({ root })}`),
    gitCheckout: (root: string, branch: string, create?: boolean) =>
      request<{ ok: true }>('/api/git/checkout', { method: 'POST', body: JSON.stringify({ root, branch, create }) }),
    gitWorktrees: (root?: string) => request<GitWorktreesResponse>(`/api/git/worktrees${qs({ root })}`),
    gitCreateWorktree: (
      root: string,
      opts: { branch: string; path?: string; baseBranch?: string; createBranch?: boolean },
    ) =>
      request<{ worktree: GitWorktree }>('/api/git/worktrees', {
        method: 'POST',
        body: JSON.stringify({ root, ...opts }),
      }),
    gitRemoveWorktree: (root: string, path: string, force?: boolean) =>
      request<{ ok: true }>('/api/git/worktrees', {
        method: 'DELETE',
        body: JSON.stringify({ root, path, force }),
      }),
    previewPorts: () => request<PreviewPortsResponse>('/api/preview/ports'),
  }
}
