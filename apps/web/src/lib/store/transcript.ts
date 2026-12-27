import type { AgentItem } from '@aiveos/protocol'
import type { Stream } from './types'

export const MAX_STREAM_CHARS = 200_000

export function itemKey(item: AgentItem): string {
  return item.id
}

/** Whether an item carries anything a reader would see. */
export function hasContent(item: AgentItem): boolean {
  switch (item.kind) {
    case 'message':
      return item.text.length > 0
    case 'command':
      return item.output.length > 0 || item.command.length > 0
    case 'reasoning':
      return [...item.summary, ...item.content].some((part) => part.trim().length > 0)
    default:
      return true
  }
}

/**
 * The completed item is authoritative, but it is not always *complete*: codex
 * has been observed completing a command with `exitCode: 0` and an empty
 * `aggregatedOutput` — the output only ever existed as deltas. Discarding the
 * buffer in that case loses the only copy of the text, so fold it in instead.
 * Only consulted when the item itself carries nothing.
 */
export function withStreamedFallback(item: AgentItem, streams: ReadonlyMap<string, Stream>): AgentItem {
  const buffered = streams.get(item.id)?.text
  if (!buffered) return item
  switch (item.kind) {
    case 'message':
      return item.text ? item : { ...item, text: buffered }
    case 'command':
      return item.output ? item : { ...item, output: buffered }
    case 'reasoning': {
      const hasText = [...item.summary, ...item.content].some((part) => part.trim().length > 0)
      return hasText ? item : { ...item, content: [buffered] }
    }
    default:
      return item
  }
}

export function dedupePrependedItems(workingItems: readonly AgentItem[], incoming: readonly AgentItem[]): AgentItem[] {
  const known = new Set(workingItems.map(itemKey))
  const fresh: AgentItem[] = []
  for (const item of incoming) {
    const key = itemKey(item)
    // Dedupe the incoming page against itself too, not just the transcript:
    // adding each key to `known` as it is accepted makes the invariant local.
    if (known.has(key)) continue
    known.add(key)
    fresh.push(item)
  }
  return fresh
}

export function mergeResyncedItems(
  workingItems: readonly AgentItem[],
  snapshotItems: readonly AgentItem[],
  obsolete?: ReadonlySet<string>,
): AgentItem[] {
  const snapshot = new Map(snapshotItems.map((item) => [itemKey(item), item]))
  const merged = obsolete
    ? [...snapshotItems, ...workingItems.filter((item) => !obsolete.has(itemKey(item)) && !snapshot.has(itemKey(item)))]
    : workingItems.map((item) => snapshot.get(itemKey(item)) ?? item)
  const present = new Set(merged.map(itemKey))
  for (const item of snapshotItems) if (!present.has(itemKey(item))) merged.push(item)
  return merged
}
