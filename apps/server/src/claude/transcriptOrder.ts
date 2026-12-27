/**
 * Transcript entry classification and conversation-order reconstruction.
 *
 * Mirrors the SDK's parent-chain walk and fragment re-insertion so the tail
 * reader produces the same ordering as `getSessionMessages`.
 */

/** Same shape the SDK uses for session ids. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Whether a stored message starts a turn — the same test `buildTurns` uses.
 *
 * Tool results also arrive as `user` messages, so the discriminator has to be
 * the content block type. A message that fails this still belongs to the turn
 * around it (assistant blocks, tool results) and is kept by the reader.
 */
export function isUserPrompt(message: any): boolean {
  if (message?.type !== 'user') return false
  // Subagent traffic is stored inline in some sessions; `buildTurns` skips it
  // and so must the prompt count, or the window would be cut short.
  if (message.parent_tool_use_id) return false
  const content = message?.message?.content
  if (!Array.isArray(content)) return false
  return content.some((part: any) => part?.type === 'text' || part?.type === 'image')
}

/**
 * Assistant message id — the key the SDK groups fragments of one API response
 * by. A response with parallel tool calls is stored as several assistant
 * entries with the same `message.id`.
 */
function assistantMessageId(message: any): string | undefined {
  if (message?.type !== 'assistant') return undefined
  const id = message?.message?.id
  return typeof id === 'string' ? id : undefined
}

/** A `user` entry carrying tool results rather than a prompt. */
function isToolResult(message: any): boolean {
  if (message?.type !== 'user' || !message?.parentUuid) return false
  const content = message?.message?.content
  if (!Array.isArray(content)) return false
  return content.some((part: any) => part?.type === 'tool_result')
}

/**
 * Rebuild the order `getSessionMessages` returns.
 *
 * File order is not conversation order: the JSONL is append-only, so parallel
 * tool calls are written as they finish and a sibling branch can be
 * interleaved with the branch that actually continues. The SDK walks the
 * parent chain from the newest leaf and then re-inserts fragments that share a
 * `message.id` but are off that chain after the last on-chain assistant of the
 * group (assistants sorted by timestamp, then their tool results sorted by
 * timestamp). Reproducing it matters once a session crosses the 5 MB cutoff:
 * the tail reader must not make parallel tool cards jump around compared with
 * what the same session showed before compaction / before it grew.
 *
 * Mirrors the SDK's `yBe` + `bBe` step, including the compact-boundary splice
 * that reattaches preserved messages to the post-boundary chain.
 */
export function orderTranscript(entries: any[]): any[] {
  const byUuid = new Map<string, any>()
  const childrenByParent = new Map<string, Set<string>>()
  const addChild = (parentUuid: string | undefined, childUuid: string) => {
    if (!parentUuid) return
    let children = childrenByParent.get(parentUuid)
    if (!children) {
      children = new Set()
      childrenByParent.set(parentUuid, children)
    }
    children.add(childUuid)
  }
  const reparent = (uuid: string, nextParent: string) => {
    const item = byUuid.get(uuid)
    if (!item || item.parentUuid === nextParent) return
    if (item.parentUuid) {
      const oldSet = childrenByParent.get(item.parentUuid)
      if (oldSet) {
        oldSet.delete(uuid)
        if (oldSet.size === 0) childrenByParent.delete(item.parentUuid)
      }
    }
    byUuid.set(uuid, { ...item, parentUuid: nextParent })
    addChild(nextParent, uuid)
  }

  for (const entry of entries) {
    const prev = byUuid.get(entry.uuid)
    if (prev?.parentUuid) {
      const oldSet = childrenByParent.get(prev.parentUuid)
      if (oldSet) {
        oldSet.delete(entry.uuid)
        if (oldSet.size === 0) childrenByParent.delete(prev.parentUuid)
      }
    }
    byUuid.set(entry.uuid, entry)
    addChild(entry.parentUuid, entry.uuid)
  }

  for (const entry of [...byUuid.values()]) {
    if (entry.type !== 'system' || entry.subtype !== 'compact_boundary') continue
    const preservedMessages = entry.compactMetadata?.preservedMessages
    const preservedSegment = entry.compactMetadata?.preservedSegment
    if (preservedMessages) {
      const uuids: string[] = preservedMessages.uuids
      if (uuids.length === 0 || uuids.some((uuid) => !byUuid.has(uuid))) continue
      // Chain the preserved entries in their recorded order, anchored on the
      // entry they were cut from.
      let previous = preservedMessages.anchorUuid
      for (const uuid of uuids) {
        reparent(uuid, previous)
        previous = uuid
      }
      // Everything that used to hang off the anchor now hangs off the segment
      // tail instead, so walking parents crosses the boundary.
      const head = uuids[0]
      const tail = uuids[uuids.length - 1]
      for (const childUuid of [...(childrenByParent.get(preservedMessages.anchorUuid) ?? [])]) {
        if (childUuid !== head) reparent(childUuid, tail)
      }
    } else if (preservedSegment) {
      const head = byUuid.get(preservedSegment.headUuid)
      // Same completeness rule as the branch above. Reparenting to an anchor
      // or tail that is not in the input does not bridge anything — it leaves
      // the entries hanging off a missing uuid, which makes them roots and
      // lets the newest-leaf walk drop them. Skip the splice instead.
      if (!head || !byUuid.has(preservedSegment.anchorUuid) || !byUuid.has(preservedSegment.tailUuid)) continue
      reparent(preservedSegment.headUuid, preservedSegment.anchorUuid)
      for (const childUuid of [...(childrenByParent.get(preservedSegment.anchorUuid) ?? [])]) {
        if (childUuid !== preservedSegment.headUuid) reparent(childUuid, preservedSegment.tailUuid)
      }
    }
  }

  /** Original position, used to pick the newest leaf the way the SDK does. */
  const position = new Map<string, number>()
  for (let i = 0; i < entries.length; i++) position.set(entries[i].uuid, i)

  const leaves: any[] = []
  for (const [uuid, item] of byUuid) {
    if (!childrenByParent.has(uuid)) leaves.push(item)
  }

  // Nearest user/assistant ancestor of every leaf; only user/assistant entries
  // can be the newest message (later system/attachment entries have none).
  // Memoize resolved ancestors so chains of non-conversational leaf noise do
  // not repeatedly walk the same parent path.
  const resolvedAncestor = new Map<string, any | null>()
  const seenEnds = new Set<string>()
  const ends: any[] = []
  for (const leaf of leaves) {
    let item = leaf
    const pathUuids: string[] = []
    const visited = new Set<string>()
    let found: any | null = null
    while (item) {
      if (resolvedAncestor.has(item.uuid)) {
        found = resolvedAncestor.get(item.uuid) ?? null
        break
      }
      if (visited.has(item.uuid)) break
      visited.add(item.uuid)
      if (item.type === 'user' || item.type === 'assistant') {
        found = item
        break
      }
      pathUuids.push(item.uuid)
      item = item.parentUuid ? byUuid.get(item.parentUuid) : undefined
    }
    for (const uuid of pathUuids) resolvedAncestor.set(uuid, found)
    if (found && !seenEnds.has(found.uuid)) {
      seenEnds.add(found.uuid)
      ends.push(found)
    }
  }
  if (ends.length === 0) return []

  const eligible = ends.filter((item) => !item.isSidechain && !item.teamName && !item.isMeta)
  const newest = (list: any[]) =>
    list.reduce((best, item) => ((position.get(item.uuid) ?? -1) > (position.get(best.uuid) ?? -1) ? item : best))
  const last = newest(eligible.length > 0 ? eligible : ends)

  const chain: any[] = []
  const onChain = new Set<string>()
  let item = byUuid.get(last.uuid)
  while (item) {
    if (onChain.has(item.uuid)) break
    onChain.add(item.uuid)
    chain.push(item)
    item = item.parentUuid ? byUuid.get(item.parentUuid) : undefined
  }
  chain.reverse()

  const assistants = chain.filter((message) => message.type === 'assistant')
  if (assistants.length === 0) return chain

  /** Message id -> the LAST on-chain assistant of that group (the insert anchor). */
  const anchor = new Map<string, any>()
  for (const message of assistants) {
    const id = assistantMessageId(message)
    if (id) anchor.set(id, message)
  }

  const assistantGroups = new Map<string, any[]>()
  /** Assistant uuid -> tool results that answer it. */
  const toolResults = new Map<string, any[]>()
  for (const message of byUuid.values()) {
    const id = assistantMessageId(message)
    if (id) {
      const group = assistantGroups.get(id)
      if (group) group.push(message)
      else assistantGroups.set(id, [message])
    } else if (isToolResult(message)) {
      const group = toolResults.get(message.parentUuid)
      if (group) group.push(message)
      else toolResults.set(message.parentUuid, [message])
    }
  }

  const placed = new Set(onChain)
  const insertAfter = new Map<string, any[]>()
  const handled = new Set<string>()
  for (const message of assistants) {
    const id = assistantMessageId(message)
    if (!id || handled.has(id)) continue
    handled.add(id)

    const group = assistantGroups.get(id) ?? [message]
    const fragments = group.filter((entry) => !placed.has(entry.uuid))
    const results: any[] = []
    for (const entry of group) {
      for (const result of toolResults.get(entry.uuid) ?? []) {
        if (!placed.has(result.uuid)) results.push(result)
      }
    }
    if (fragments.length === 0 && results.length === 0) continue

    const byTimestamp = (a: any, b: any) => (a.timestamp ?? '').localeCompare(b.timestamp ?? '')
    fragments.sort(byTimestamp)
    results.sort(byTimestamp)
    const inserted = [...fragments, ...results]
    for (const entry of inserted) placed.add(entry.uuid)
    insertAfter.set(anchor.get(id)!.uuid, inserted)
  }
  if (insertAfter.size === 0) return chain

  const ordered: any[] = []
  for (const message of chain) {
    ordered.push(message)
    const inserted = insertAfter.get(message.uuid)
    if (inserted) for (const entry of inserted) ordered.push(entry)
  }
  return ordered
}
