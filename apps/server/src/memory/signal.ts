import crypto from 'node:crypto'
import type { AgentItem, MemorySignal, MemorySignalKind } from '@aiveos/protocol'
import { hasControl, memoryProvider, sourceId, workspacePath } from './scope.js'

const labels: Record<MemorySignalKind, string> = {
  correction: 'Explicit user correction',
  decision: 'Explicit user decision',
  test_result: 'Test exit status',
  failure: 'Turn failed',
  compaction: 'Session compacted',
}
const testCommand =
  /^\s*(?:go\s+test|cargo\s+test|npm\s+(?:test|run\s+test)|pnpm\s+(?:test|run\s+test)|yarn\s+test|pytest|uv\s+run\s+pytest|dotnet\s+test|mvn\s+test|gradle\s+test)(?:\s|$)/
const sensitive =
  /(?:\b(?:api[_ -]?key|access[_ -]?token|bearer|secret|password|credentials?|authorization)\b\s*(?:[:=]|\s)|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|AKIA|AIza)[\w-]{12,}|-----BEGIN|(?:密码|密钥|凭据|令牌)[：:]|[^\s:@]+:[^\s/@]+@|https?:\/\/\S+|[A-Za-z0-9_+/=-]{32}|(?:\b\d{1,3}\.){3}\d{1,3}\b|[\w.+-]+@[\w-]+\.\w+)/i
const operational =
  /(?:exploit|reverse\s+shell|payload|weapon|credential\s+theft|bypass\s+(?:security|screening)|漏洞利用|反弹\s*shell|攻击载荷|绕过.{0,12}(?:认证|审查)|武器化)/i
export const failureSummary = 'Provider reported an unsuccessful turn.'

export function cleanSignalText(value: string): string | undefined {
  const text = value.trim()
  if (!text || Buffer.byteLength(text) > 600 || hasControl(text) || sensitive.test(text) || operational.test(text))
    return
  return text
}

export type ItemSignal = Pick<MemorySignal, 'item' | 'kind' | 'summary' | 'exitCode'>

export function itemSignal(item: AgentItem): ItemSignal | undefined {
  if (!sourceId.test(item.id)) return
  if (item.kind === 'message' && item.role === 'user' && !item.images?.length) {
    const detail = cleanSignalText(item.text)
    if (!detail) return
    const correction = /^(?:更正|纠正|用户纠正|correction|corrected)\s*[:：]\s*(.+)$/iu.exec(detail)
    if (correction) return { item: item.id, kind: 'correction', summary: correction[1] }
    const decision = /^(?:决定|决策|项目决定|decision|decided)\s*[:：]\s*(.+)$/iu.exec(detail)
    if (decision) return { item: item.id, kind: 'decision', summary: decision[1] }
  }
  if (item.kind === 'command' && (item.status === 'done' || item.status === 'failed')) {
    const command = item.command.match(testCommand)?.[0].trim()
    const { exitCode } = item
    if (
      command &&
      !/[;&|<>]/.test(item.command) &&
      !hasControl(item.command) &&
      typeof exitCode === 'number' &&
      Number.isInteger(exitCode) &&
      Math.abs(exitCode) <= 65_535
    )
      return { item: item.id, kind: 'test_result', summary: `${command} returned exit code ${exitCode}`, exitCode }
  }
  if (item.kind === 'compaction' && item.status === 'done')
    return { item: item.id, kind: 'compaction', summary: 'Provider reported a session compaction boundary.' }
}

// The Hub checks the complete shape again before assigning its authenticated runner ID.
export function validateSignal(value: unknown): MemorySignal | undefined {
  if (!value || typeof value !== 'object') return
  const { provider, session, turn, item, cwd, kind, summary, exitCode } = value as Partial<MemorySignal>
  const path = workspacePath(cwd)
  if (
    !path ||
    typeof provider !== 'string' ||
    !memoryProvider.test(provider) ||
    typeof session !== 'string' ||
    !sourceId.test(session) ||
    typeof turn !== 'string' ||
    !sourceId.test(turn) ||
    typeof item !== 'string' ||
    !sourceId.test(item) ||
    typeof kind !== 'string' ||
    !Object.hasOwn(labels, kind) ||
    typeof summary !== 'string' ||
    !cleanSignalText(summary)
  )
    return
  if (kind === 'test_result') {
    const command = summary.match(testCommand)?.[0].trim()
    if (
      !command ||
      typeof exitCode !== 'number' ||
      !Number.isInteger(exitCode) ||
      Math.abs(exitCode) > 65_535 ||
      `${command} returned exit code ${exitCode}` !== summary
    )
      return
  } else if (exitCode !== undefined) return
  if (kind === 'compaction' && summary !== 'Provider reported a session compaction boundary.') return
  if (kind === 'failure' && summary !== failureSummary) return
  return { provider, session, turn, item, cwd: path, kind, summary: summary.trim(), exitCode }
}

export function signalKey(signal: MemorySignal, runner = '') {
  const { provider, session, turn, item, kind, summary, exitCode } = signal
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([runner, provider, session, turn, item, kind, summary, exitCode]))
    .digest('hex')
}

export function signalTitle(kind: MemorySignalKind) {
  return labels[kind]
}
