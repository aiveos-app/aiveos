import crypto from 'node:crypto'
import type { AgentItem, MemorySignal, MemorySignalKind } from '@aiveos/protocol'
import { hasControl, memoryProvider, sourceId, workspacePath } from './scope.js'
import { memoryEnvironment } from './environment.js'

const labels: Record<MemorySignalKind, string> = {
  correction: 'Explicit user correction',
  decision: 'Explicit user decision',
  test_result: 'Test exit status',
  failure: 'Turn failed',
  compaction: 'Session compacted',
  user_prompt: 'User prompt',
  tool_activity: 'Tool activity',
  assistant_reply: 'Assistant reply',
  turn_status: 'Turn status',
  lesson_recall: 'Lesson context provided',
}
const summaryLimit = 600
const testCommand =
  /^\s*(?:go\s+test|cargo\s+test|(?:npm|pnpm|bun)\s+(?:test|run\s+test)|yarn\s+test|pytest|uv\s+run\s+pytest|dotnet\s+test|mvn\s+test|gradle\s+test)(?:\s|$)/
const sensitive =
  /(?:\b(?:api[_ -]?key|access[_ -]?token|bearer|secret|password|credentials?|authorization)\b\s*(?:[:=]|\s)|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|AKIA|AIza)[\w-]{12,}|-----BEGIN|(?:密码|密钥|凭据|令牌)[：:]|[^\s:@]+:[^\s/@]+@|https?:\/\/\S+|[A-Za-z0-9_+/=-]{32}|(?:\b\d{1,3}\.){3}\d{1,3}\b|[\w.+-]+@[\w-]+\.\w+)/i
const operational =
  /(?:exploit|reverse\s+shell|payload|weapon|credential\s+theft|bypass\s+(?:security|screening)|漏洞利用|反弹\s*shell|攻击载荷|绕过.{0,12}(?:认证|审查)|武器化)/i
const privateValues = /(?:https?:\/\/\S+|[\w.+-]+@[\w.+-]+\.\w+|(?:\b\d{1,3}\.){3}\d{1,3}\b|[A-Za-z0-9_+/=-]{32,})/gi
const credentialAssignment =
  /\b(?:[a-z\d_-]+[_-])?(?:api[_ -]?key|(?:access|auth|refresh)[_ -]?token|client[_ -]?secret|private[_ -]?key|secret|password|credentials?|authorization)["']?\s*[:=]/i
export const failureSummary = 'Provider reported an unsuccessful turn.'

export function cleanSignalText(value: string): string | undefined {
  const text = value.trim()
  if (
    !text ||
    Buffer.byteLength(text) > summaryLimit ||
    hasControl(text) ||
    sensitive.test(text) ||
    operational.test(text)
  )
    return
  return text
}

export type ItemSignal = Pick<MemorySignal, 'item' | 'kind' | 'summary' | 'exitCode' | 'exactTestCommand' | 'operation'>

const maxCaptureScan = 4_096

function omitPrivateBlocks(value: string): string {
  if (!value.includes('<')) return value
  let depth = 0
  let offset = 0
  let output = ''
  for (const match of value.matchAll(/<\/?private(?=[\s>]|$)[^>]*(?:>|$)/gi)) {
    if (depth === 0) output += `${value.slice(offset, match.index)} `
    if (match[0].startsWith('</')) depth = Math.max(0, depth - 1)
    else depth++
    offset = match.index + match[0].length
  }
  return depth === 0 ? output + value.slice(offset) : output
}

function captureText(value: string): string | undefined {
  const omitted = omitPrivateBlocks(value)
  const overScanLimit = omitted.length > maxCaptureScan + 256
  const normalized = (overScanLimit ? omitted.slice(0, maxCaptureScan + 256) : omitted).replace(/[\t\r\n]+/g, ' ')
  const visible = overScanLimit
    ? (() => {
        const cut = normalized.lastIndexOf(' ', maxCaptureScan)
        return normalized.slice(0, cut > summaryLimit * 2 ? cut : maxCaptureScan)
      })()
    : normalized
  if (
    hasControl(visible) ||
    /-----BEGIN/i.test(visible) ||
    operational.test(visible) ||
    credentialAssignment.test(visible)
  )
    return
  const redacted = visible.replace(privateValues, '[redacted]').trim().replace(/\s+/gu, ' ')
  if (sensitive.test(redacted) || !redacted.replaceAll('[redacted]', '').trim()) return
  if (Buffer.byteLength(redacted) <= summaryLimit && !overScanLimit) return cleanSignalText(redacted)
  let result = ''
  let bytes = Buffer.byteLength('…')
  for (const character of redacted) {
    bytes += Buffer.byteLength(character)
    if (bytes > summaryLimit) break
    result += character
  }
  return cleanSignalText(`${result.trimEnd()}…`)
}

// Use stable opaque IDs for custom tools. Never forward executable arguments, paths or diffs.
function operationOf(item: AgentItem): MemorySignal['operation'] {
  if (!('status' in item) || item.status === 'running') return
  const status = item.status
  const opaque = (name: string) => 'custom.' + crypto.createHash('sha256').update(name).digest('hex').slice(0, 16)
  if (item.kind === 'command') {
    if (/[;&|<>$`]/.test(item.command) || hasControl(item.command)) return
    const [bin, sub, target] = item.command.trim().toLowerCase().split(/\s+/, 3)
    if (!bin) return
    const known =
      /^(npm|pnpm|yarn|bun|go|cargo|git|uv|python|pytest|dotnet|mvn|gradle|rg|grep|gofmt|prettier|make|tsc|eslint|docker)$/
    const verb =
      /^(install|ci|add|update|build|check|run|test|lint|format|fmt|typecheck|status|diff|log|commit|fetch|pull|push|restore|clean|verify|pytest|dev|start)$/
    let action = known.test(bin) ? bin : opaque(bin)
    if (known.test(bin) && sub && verb.test(sub)) {
      action += '.' + sub
      if (sub === 'run' && target && verb.test(target)) action += '.' + target
    }
    return {
      tool: 'shell',
      action,
      status: status === 'done' && item.exitCode ? 'failed' : status,
    }
  }
  if (item.kind === 'fileChange') {
    const categories = item.changes.map(({ path }) => {
      const base = path.split(/[\\/]/).pop()?.toLowerCase()
      if (base === 'package.json' || base === 'go.mod' || base === 'cargo.toml') return 'manifest'
      if (base && /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|cargo\.lock|go\.sum)$/.test(base))
        return 'lockfile'
      if (base?.startsWith('changelog')) return 'changelog'
      if (base && /(?:\.test\.|\.spec\.|_test\.)/.test(base)) return 'tests'
      if (base?.endsWith('.md')) return 'docs'
      return 'source'
    })
    return {
      tool: 'files',
      action: [...new Set(categories)].sort().join('.') || 'unknown',
      status,
    }
  }
  if (item.kind === 'webSearch') return { tool: 'web', action: 'search', status }
  if (item.kind === 'tool') return { tool: 'tool', action: opaque(item.name), status }
  if (item.kind === 'mcpTool')
    return {
      tool: 'mcp',
      action: opaque(item.server + '/' + item.tool),
      status,
    }
}

function toolActivity(item: AgentItem): ItemSignal | undefined {
  if (!('status' in item) || item.status === 'running') return
  const operation = operationOf(item)
  let name: string
  switch (item.kind) {
    case 'command': {
      const executable = /^\s*([a-z][\w.-]{0,31})(?=\s|$)/i.exec(item.command)?.[1]
      name =
        executable && !operation?.action.startsWith('custom.') && cleanSignalText(executable)
          ? `Shell command (${executable})`
          : 'Shell command'
      break
    }
    case 'fileChange':
      name = `File changes (${item.changes.length} files)`
      break
    case 'mcpTool':
    case 'tool':
      name = item.kind === 'mcpTool' ? 'MCP tool' : 'Tool call'
      break
    case 'webSearch':
      name = 'Web search'
      break
    default:
      return
  }
  return {
    item: item.id,
    kind: 'tool_activity',
    ...(operation ? { operation } : {}),
    summary: `${name} was ${item.status === 'done' ? 'completed' : item.status}.`,
  }
}

export function itemSignals(item: AgentItem): ItemSignal[] {
  if (!sourceId.test(item.id)) return []
  if (item.kind === 'message') {
    if (item.phase === 'commentary' || item.phase === 'partial_answer') return []
    const summary = captureText(item.text)
    if (!summary) return []
    if (item.role === 'assistant') return [{ item: item.id, kind: 'assistant_reply', summary }]
    const correction = /^(?:更正|纠正|用户纠正|correction|corrected)\s*[:：]\s*(.+)$/iu.exec(summary)
    if (correction) return [{ item: item.id, kind: 'correction', summary: correction[1] }]
    const decision = /^(?:决定|决策|项目决定|decision|decided)\s*[:：]\s*(.+)$/iu.exec(summary)
    if (decision) return [{ item: item.id, kind: 'decision', summary: decision[1] }]
    return [{ item: item.id, kind: 'user_prompt', summary }]
  }
  const activity = toolActivity(item)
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
    ) {
      const test: ItemSignal = {
        item: item.id,
        kind: 'test_result',
        summary: `${command} returned exit code ${exitCode}`,
        exitCode,
        ...(item.command.trim() === command ? { exactTestCommand: command } : {}),
      }
      return activity ? [test, activity] : [test]
    }
  }
  if (item.kind === 'compaction' && item.status === 'done')
    return [{ item: item.id, kind: 'compaction', summary: 'Provider reported a session compaction boundary.' }]
  return activity ? [activity] : []
}

// The Hub checks the complete shape again before assigning its authenticated runner ID.
export function validateSignal(value: unknown): MemorySignal | undefined {
  if (!value || typeof value !== 'object') return
  const {
    provider,
    session,
    turn,
    item,
    cwd,
    kind,
    summary,
    exitCode,
    exactTestCommand,
    operation,
    environment,
    occurredAt,
    historical,
    lessonReferences,
  } = value as Partial<MemorySignal>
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
    !cleanSignalText(summary) ||
    (occurredAt !== undefined && (!Number.isSafeInteger(occurredAt) || occurredAt < 1 || occurredAt > 8.64e15)) ||
    (historical !== undefined && typeof historical !== 'boolean')
  )
    return
  if (
    operation !== undefined &&
    (kind !== 'tool_activity' ||
      !operation ||
      !['shell', 'files', 'mcp', 'tool', 'web'].includes(operation.tool) ||
      !['done', 'failed', 'declined'].includes(operation.status) ||
      typeof operation.action !== 'string' ||
      !/^[a-z][a-z0-9.]{0,63}$/.test(operation.action) ||
      !cleanSignalText(operation.action))
  )
    return
  if (kind === 'test_result') {
    const command = summary.match(testCommand)?.[0].trim()
    if (
      !command ||
      typeof exitCode !== 'number' ||
      !Number.isInteger(exitCode) ||
      Math.abs(exitCode) > 65_535 ||
      `${command} returned exit code ${exitCode}` !== summary ||
      (exactTestCommand !== undefined && exactTestCommand !== command)
    )
      return
  } else if (exitCode !== undefined || exactTestCommand !== undefined) return
  if (kind === 'compaction' && summary !== 'Provider reported a session compaction boundary.') return
  if (kind === 'failure' && summary !== failureSummary) return
  if (kind === 'turn_status' && summary !== 'Turn completed.' && summary !== 'Turn interrupted.') return
  if (kind === 'lesson_recall') {
    if (
      summary !== 'Lesson context provided.' ||
      item !== 'lesson-context' ||
      historical ||
      !Array.isArray(lessonReferences) ||
      lessonReferences.length < 1 ||
      lessonReferences.length > 3 ||
      lessonReferences.some(
        (ref) =>
          !ref ||
          typeof ref.memoryId !== 'string' ||
          !sourceId.test(ref.memoryId) ||
          !Number.isSafeInteger(ref.version) ||
          ref.version < 1,
      ) ||
      new Set(lessonReferences.map((ref) => ref.memoryId)).size !== lessonReferences.length
    )
      return
  } else if (lessonReferences !== undefined) return
  if (['user_prompt', 'assistant_reply', 'tool_activity'].includes(kind) && captureText(summary) !== summary) return
  const sanitizedEnvironment = memoryEnvironment(environment)
  return {
    provider,
    session,
    turn,
    item,
    cwd: path,
    kind,
    summary: summary.trim(),
    exitCode,
    ...(operation
      ? {
          operation: {
            tool: operation.tool,
            action: operation.action,
            status: operation.status,
          },
        }
      : {}),
    ...(exactTestCommand === undefined ? {} : { exactTestCommand }),
    ...(occurredAt === undefined ? {} : { occurredAt }),
    ...(historical ? { historical } : {}),
    ...(lessonReferences
      ? {
          lessonReferences: lessonReferences.map(({ memoryId, version }) => ({
            memoryId,
            version,
          })),
        }
      : {}),
    ...(sanitizedEnvironment ? { environment: sanitizedEnvironment } : {}),
  }
}

export function signalKey(signal: MemorySignal, runner = '') {
  const { provider, session, turn, item, kind } = signal
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([runner, provider, session, turn, item, kind]))
    .digest('hex')
}

export function signalTitle(kind: MemorySignalKind) {
  return labels[kind]
}
