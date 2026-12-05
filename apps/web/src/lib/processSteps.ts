import type { AgentItem, ItemStatus } from '@aiveos/protocol'
import { filePathKey } from './fileLink'

type ToolItem = Extract<AgentItem, { kind: 'tool' }>

export function isReadTool(item: ToolItem) {
  return item.label === '读取文件' || /^(read|read_file)$/i.test(item.name)
}

export function isSearchTool(item: ToolItem) {
  return (
    item.label === '搜索' ||
    /^(grep|glob|list|search|search_code|code_search|find_files|grep_search|list_files)$/i.test(item.name)
  )
}

function isFileEditTool(item: ToolItem) {
  return (
    item.label === '编辑文件' ||
    item.label === '写入文件' ||
    /^(edit|edit_file|write|write_file|multiedit|patch|apply_patch)$/i.test(item.name)
  )
}

export function readFileInput(input: unknown): { params: Record<string, unknown>; path: string } | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const params = input as Record<string, unknown>
  for (const key of ['Path', 'file_path', 'filePath', 'path', 'file']) {
    const value = params[key]
    if (typeof value === 'string' && value.trim()) return { params, path: value }
  }
  return null
}

export function stepStatus(item: AgentItem): ItemStatus | undefined {
  if (item.kind === 'command' && item.status !== 'running' && item.exitCode != null && item.exitCode !== 0)
    return 'failed'
  if ((item.kind === 'tool' || item.kind === 'mcpTool') && item.error) return 'failed'
  return 'status' in item ? item.status : undefined
}

export function commandStepKind(item: Extract<AgentItem, { kind: 'command' }>) {
  const actions = item.actions
  if (actions?.length && actions.every((action) => action.type === 'read')) return 'read'
  if (actions?.length && actions.every((action) => action.type === 'search' || action.type === 'listFiles'))
    return 'search'
  return 'command'
}

function hasReasoningText(item: Extract<AgentItem, { kind: 'reasoning' }>) {
  return [...item.summary, ...item.content].some((part) => part.trim().length > 0)
}

function completedStep(item: AgentItem, streamingItems: ReadonlySet<string>, foldFailedCommands: boolean) {
  if (item.kind === 'tool' && item.name === 'update_steps') return false
  if (item.kind === 'reasoning') return !streamingItems.has(item.id) && hasReasoningText(item)
  if (
    foldFailedCommands &&
    stepStatus(item) === 'failed' &&
    (item.kind === 'command' || item.kind === 'fileChange' || (item.kind === 'tool' && isFileEditTool(item)))
  )
    return true
  return ['command', 'tool', 'mcpTool', 'webSearch', 'fileChange'].includes(item.kind) && stepStatus(item) === 'done'
}

/** Join adjacent completed process steps within a turn. */
export function groupProcessSteps(
  items: AgentItem[],
  streamingItems: ReadonlySet<string> = new Set(),
  foldFailedCommands = true,
): AgentItem[][] {
  const groups: AgentItem[][] = []
  for (const item of items) {
    // Providers retain empty messages, reasoning placeholders and unknown items
    // in history even when no card is rendered for them.
    if (!streamingItems.has(item.id)) {
      if (item.kind === 'unknown') continue
      if (item.kind === 'reasoning' && !hasReasoningText(item)) continue
      if (item.kind === 'message' && item.role === 'assistant' && !item.text.trim() && !item.images?.length) continue
    }
    const last = groups.at(-1)
    if (
      last &&
      completedStep(last[0], streamingItems, foldFailedCommands) &&
      completedStep(item, streamingItems, foldFailedCommands)
    )
      last.push(item)
    else groups.push([item])
  }
  return groups
}

export function readGroupSummary(items: AgentItem[], compact = false) {
  const paths = new Set<string>()
  let unknown = 0
  for (const item of items) {
    const inputs =
      item.kind === 'command'
        ? (item.actions ?? [])
        : item.kind === 'tool'
          ? Array.isArray(item.input)
            ? item.input
            : [item.input]
          : []
    const files = inputs.map(readFileInput)
    if (!files.length || files.some((file) => !file)) unknown++
    for (const file of files) if (file) paths.add(filePathKey(file.path))
  }
  if (compact) return unknown ? `${items.length}\u00a0次读取` : `${paths.size}\u00a0个文件读取`
  return unknown ? `已完成 ${items.length} 次读取` : `已读取 ${paths.size} 个文件`
}

export function processGroupSummary(items: AgentItem[], compact = false) {
  const reads: AgentItem[] = []
  let thoughts = 0
  let commands = 0
  let searches = 0
  let skills = 0
  let tools = 0
  let changes = 0
  for (const item of items) {
    if (item.kind === 'reasoning') thoughts++
    else if (item.kind === 'command' && stepStatus(item) === 'failed') commands++
    else if (
      (item.kind === 'tool' && isReadTool(item)) ||
      (item.kind === 'command' && commandStepKind(item) === 'read')
    )
      reads.push(item)
    else if (
      item.kind === 'webSearch' ||
      (item.kind === 'tool' && isSearchTool(item)) ||
      (item.kind === 'command' && commandStepKind(item) === 'search')
    )
      searches++
    else if (item.kind === 'command') commands++
    else if (item.kind === 'fileChange') changes++
    else if (item.kind === 'tool' && /^skill$/i.test(item.name)) skills++
    else tools++
  }
  return [
    thoughts && (compact ? `${thoughts}\u00a0思考` : `思考 ${thoughts} 次`),
    reads.length && readGroupSummary(reads, compact),
    commands && (compact ? `${commands}\u00a0命令` : `已运行 ${commands} 条命令`),
    searches && (compact ? `${searches}\u00a0检索` : `已检索 ${searches} 次`),
    skills && (compact ? `${skills}\u00a0技能` : `调用 ${skills} 次技能`),
    changes && (compact ? `${changes}\u00a0次改动` : `${changes} 次文件修改`),
    tools && (compact ? `${tools}\u00a0工具` : `调用 ${tools} 次工具`),
  ]
    .filter(Boolean)
    .join(' · ')
}
