import type { AgentItem } from '@aiveos/protocol'
import { findPreviewLink } from './preview'

export function latestTurnItems(items: AgentItem[], turnId: string | null, turnOf: (id: string) => string | undefined) {
  const last = turnId ?? turnOf(items.at(-1)?.id ?? '')
  if (!last) return []
  return items.filter((item) => turnOf(item.id) === last)
}

// Only count direct test commands with a reported outcome. A shell pipeline, compound
// command or an assistant's description is not an exit status for a test run.
const testCommand =
  /^(?:(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?(?:test(?::[\w-]+)?|vitest|jest)|(?:npx\s+)?(?:vitest|jest|playwright\s+test)|(?:python3?\s+-m\s+)?pytest|go\s+test|cargo\s+test|node\s+--test)(?:\s|$)/i
export function turnReview(items: AgentItem[]) {
  const files = new Set<string>()
  let target: string | undefined,
    passed = 0,
    failed = 0,
    unknown = 0
  for (const item of items) {
    if (item.kind === 'fileChange' && item.status === 'done')
      for (const file of item.changes) files.add(file.movePath ?? file.path)
    if (item.kind === 'message' && item.role === 'assistant') target = findPreviewLink(item.text) ?? target
    if (item.kind !== 'command') continue
    if (item.status !== 'failed' && item.status !== 'declined') target = findPreviewLink(item.output) ?? target
    if (!testCommand.test(item.command.trim()) || /[;&|\r\n]/.test(item.command.trim())) continue
    if (item.status === 'failed' || (item.exitCode != null && item.exitCode !== 0)) failed++
    else if (item.status === 'done' && item.exitCode === 0) passed++
    else unknown++
  }
  return { files: [...files], target, passed, failed, unknown }
}
