import path from 'node:path'
import type {
  GitCommitDiffResponse,
  GitCommitFileChange,
  GitCommitRef,
  GitLogCommit,
  GitLogResponse,
} from '@aiveos/protocol'
import { execGit, resolveRepoRoot } from './gitExec.js'
import { resolveInside, WorkspaceError } from './pathGuard.js'

const COMMIT_HASH_RE = /^[a-fA-F0-9]{4,40}$/
const DEFAULT_LOG_LIMIT = 30
const MAX_LOG_LIMIT = 100
const MAX_COMMIT_DIFF_CHARS = 512 * 1024

function parseCommitRefs(raw: string): GitCommitRef[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  const refs: GitCommitRef[] = []
  for (const part of trimmed.split(',')) {
    const token = part.trim()
    if (!token) continue
    if (token.startsWith('HEAD -> ')) {
      refs.push({ name: token.slice('HEAD -> '.length).trim(), kind: 'head' })
    } else if (token === 'HEAD') {
      refs.push({ name: 'HEAD', kind: 'head' })
    } else if (token.startsWith('tag: ')) {
      refs.push({ name: token.slice('tag: '.length).trim(), kind: 'tag' })
    } else if (token.includes('/')) {
      refs.push({ name: token, kind: 'remote' })
    } else {
      refs.push({ name: token, kind: 'branch' })
    }
  }
  return refs
}

export async function gitLog(
  roots: string[],
  root: string,
  opts: { limit?: number; skip?: number; all?: boolean } = {},
): Promise<GitLogResponse> {
  let repoRoot: string
  try {
    repoRoot = await resolveRepoRoot(roots, root)
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === 'not_git_repository') {
      return { isRepo: false, repoRoot: '', commits: [], hasMore: false }
    }
    throw error
  }

  const limit =
    typeof opts.limit === 'number' && Number.isFinite(opts.limit)
      ? Math.max(1, Math.min(Math.floor(opts.limit), MAX_LOG_LIMIT))
      : DEFAULT_LOG_LIMIT
  const skip = typeof opts.skip === 'number' && Number.isFinite(opts.skip) ? Math.max(0, Math.floor(opts.skip)) : 0

  let raw: string
  try {
    raw = await execGit(
      [
        '-c',
        'core.quotePath=false',
        'log',
        '-n',
        String(limit + 1),
        '--skip',
        String(skip),
        '--date-order',
        ...(opts.all ? ['--all'] : []),
        '--format=%H%x1f%h%x1f%P%x1f%s%x1f%an%x1f%ae%x1f%ct%x1f%D%x1e',
      ],
      repoRoot,
    )
  } catch (error) {
    const msg = error instanceof Error ? error.message : ''
    // Empty repository with no commits yet.
    if (/does not have any commits yet|ambiguous argument 'HEAD'|unknown revision/i.test(msg)) {
      return { isRepo: true, repoRoot, commits: [], hasMore: false }
    }
    throw error
  }

  const commits: GitLogCommit[] = []
  for (const record of raw.split('\x1e')) {
    const line = record.replace(/^\r?\n+/, '')
    if (!line) continue
    const [hash, shortHash, parentsRaw, subject, author, email, tsRaw, refsRaw] = line.split('\x1f')
    if (!hash) continue
    const seconds = Number(tsRaw)
    commits.push({
      hash,
      shortHash: shortHash || hash.slice(0, 7),
      parents: parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [],
      subject: subject ?? '',
      author: author ?? '',
      ...(email ? { email } : {}),
      committedAt: Number.isFinite(seconds) ? seconds * 1000 : 0,
      refs: parseCommitRefs(refsRaw ?? ''),
    })
  }

  const hasMore = commits.length > limit
  return {
    isRepo: true,
    repoRoot,
    commits: hasMore ? commits.slice(0, limit) : commits,
    hasMore,
  }
}

export async function gitCommitDiff(
  roots: string[],
  root: string,
  hash: string,
  filePath?: string,
): Promise<GitCommitDiffResponse> {
  const cleanHash = hash.trim()
  if (!COMMIT_HASH_RE.test(cleanHash)) {
    throw new WorkspaceError('提交哈希格式无效。', 400)
  }
  const repoRoot = await resolveRepoRoot(roots, root)

  let scope: string | undefined
  if (filePath?.trim()) {
    const normalized = filePath.trim().replace(/\\/g, '/')
    if (path.isAbsolute(normalized)) {
      const target = resolveInside(roots, normalized, repoRoot)
      const rel = path.relative(repoRoot, target).split(path.sep).join('/')
      if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) {
        throw new WorkspaceError('所选路径不属于当前仓库。', 403)
      }
      scope = rel
    } else {
      const cleanRel = path.posix.normalize(normalized).replace(/^\.\//, '')
      if (!cleanRel || cleanRel === '..' || cleanRel.startsWith('../')) {
        throw new WorkspaceError('所选路径不属于当前仓库。', 403)
      }
      scope = cleanRel
    }
  }

  const metaRaw = await execGit(
    [
      '-c',
      'core.quotePath=false',
      'show',
      '--no-color',
      '--no-patch',
      '--format=%H%x1f%s%x1f%b%x1f%an%x1f%ct',
      cleanHash,
    ],
    repoRoot,
  )
  const [fullHash, subject, bodyRaw, author, tsRaw] = metaRaw.split('\x1f')
  const filesRaw = await execGit(
    ['-c', 'core.quotePath=false', 'diff-tree', '--no-commit-id', '--name-status', '-r', '-M', '--root', cleanHash],
    repoRoot,
  )
  const files: GitCommitFileChange[] = []
  for (const line of filesRaw.split(/\r?\n/)) {
    if (!line.trim()) continue
    const cols = line.split('\t')
    const rawStatus = cols[0] ?? 'M'
    const code = rawStatus[0] ?? 'M'
    if ((code === 'R' || code === 'C') && cols[1] && cols[2]) {
      files.push({ status: code, origPath: cols[1], path: cols[2] })
    } else if (cols[1]) {
      files.push({ status: code, path: cols[1] })
    }
  }

  const diffArgs = [
    '-c',
    'core.quotePath=false',
    '--literal-pathspecs',
    'show',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--format=',
    cleanHash,
  ]
  if (scope) diffArgs.push('--', scope)
  let diff = await execGit(diffArgs, repoRoot)
  if (diff.length > MAX_COMMIT_DIFF_CHARS) {
    diff = `${diff.slice(0, MAX_COMMIT_DIFF_CHARS)}\n... (diff truncated)`
  }
  const seconds = Number((tsRaw ?? '').trim())
  const body = (bodyRaw ?? '').trim()
  return {
    repoRoot,
    hash: (fullHash ?? cleanHash).trim(),
    subject: subject ?? '',
    ...(body ? { body } : {}),
    author: author ?? '',
    committedAt: Number.isFinite(seconds) ? seconds * 1000 : 0,
    files,
    diff,
  }
}
