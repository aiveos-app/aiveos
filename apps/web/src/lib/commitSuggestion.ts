import type { AgentItem, GitStatusResponse } from '@aiveos/protocol'
import { registerLogoutCleanup } from './runtime'

type Request = {
  runner: string
  repo: string
  branch: string | null
  revision: string
  threadId?: string
  prompt: string
  expires: number
  suggestion?: string
}
const requests = new Map<string, Request>()
const keyOf = (runner: string, repo: string, branch: string | null) => JSON.stringify([runner, repo, branch])
function prune() {
  for (const [key, r] of requests) if (r.expires <= Date.now()) requests.delete(key)
}
export function clearCommitRequests() {
  requests.clear()
}
registerLogoutCleanup(clearCommitRequests)
export function requestCommitTitle(runner: string, status: GitStatusResponse, diff: string) {
  const { branch, repoRoot: repo, stagedRevision: revision } = status
  const id = crypto.getRandomValues(new Uint32Array(2)).join('-')
  const prompt =
    '请仅根据以下已暂存差异拟一条简短的 Git 提交信息，只回复一行纯文本，不执行提交或推送。' +
    (diff.length > 24000 ? '（差异已截断）' : '') +
    '\n请求编号 ' +
    id +
    '\n\n' +
    diff.slice(0, 24000)
  prune()
  const key = keyOf(runner, repo, branch)
  const request = {
    runner,
    repo,
    branch,
    revision: revision ?? '',
    prompt,
    expires: Date.now() + 15 * 60 * 1000,
  } as Request
  if (revision) {
    if (requests.size >= 20) requests.delete(requests.keys().next().value!)
    requests.set(key, request)
  }
  return {
    text: prompt,
    onInsert: (threadId: string) => {
      request.threadId = threadId
    },
  }
}
// A response is eligible only if this exact prompt was actually sent in the bound turn.
export function collectCommitTitle(runner: string, threadId: string, items: AgentItem[]) {
  prune()
  const reply = items.findLast((i) => i.kind === 'message' && i.role === 'assistant' && i.phase !== 'commentary')
  if (reply?.kind !== 'message' || reply.phase === 'partial_answer') return
  const title = reply.text.trim().replace(/^`([^`]+)`$/, '$1')
  if (!title || title.length > 160 || /[\r\n]|^```/.test(title)) return
  for (const request of requests.values()) {
    if (request.runner !== runner || request.threadId !== threadId || request.suggestion) continue
    if (!items.some((i) => i.kind === 'message' && i.role === 'user' && i.text.trim().endsWith(request.prompt.trim())))
      continue
    request.suggestion = title
    return request.repo
  }
}
export function commitTitleFor(runner: string, status: GitStatusResponse, threadId?: string) {
  prune()
  const request = requests.get(keyOf(runner, status.repoRoot, status.branch))
  if (threadId && request?.threadId !== threadId) return
  return request && request.revision === status.stagedRevision ? request.suggestion : undefined
}
export function dismissCommitTitle(runner: string, status: GitStatusResponse) {
  requests.delete(keyOf(runner, status.repoRoot, status.branch))
}
