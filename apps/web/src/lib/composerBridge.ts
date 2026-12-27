import { MAX_IMAGES, type PreparedImage } from './image'
import { chatDrafts } from './chatDrafts'
import { registerLogoutCleanup } from './runtime'
export interface ComposerInsertPayload {
  images?: PreparedImage[]
  onInsert?: (threadId: string) => void
  text: string
  send?: boolean
  runnerId?: string
  cwd?: string
  threadId?: string
}

type Handler = (payload: ComposerInsertPayload) => boolean

const handlers: Handler[] = []
const pending = new Map<string, ComposerInsertPayload>()

export function clearPendingInserts() {
  pending.clear()
}

registerLogoutCleanup(clearPendingInserts)

export function subscribeComposerInsert(handler: Handler): () => void {
  handlers.push(handler)
  for (const [key, queued] of pending) if (handler(queued)) pending.delete(key)
  return () => {
    const idx = handlers.indexOf(handler)
    if (idx !== -1) handlers.splice(idx, 1)
  }
}

export function requestComposerInsert(payload: ComposerInsertPayload): boolean {
  const key = JSON.stringify([payload.runnerId, payload.cwd, payload.threadId])
  const prior = pending.get(key)
  if (payload.images?.length) {
    const saved = chatDrafts.get(JSON.stringify([payload.runnerId, payload.threadId]))
    if ((saved?.images.length ?? 0) + (prior?.images?.length ?? 0) + payload.images.length > MAX_IMAGES)
      throw new Error('会话草稿图片已达上限，请先移除部分图片。')
  }
  // Try handlers in reverse registration order (most recently focused/mounted first).
  for (let i = handlers.length - 1; i >= 0; i--) {
    if (handlers[i](payload)) return true
  }
  const text = prior ? [prior.text, payload.text].join('\n\n') : payload.text
  pending.set(key, {
    ...payload,
    text,
    send: false,
    images: [...(prior?.images ?? []), ...(payload.images ?? [])],
    onInsert:
      prior?.onInsert && payload.onInsert
        ? (id) => {
            prior.onInsert?.(id)
            payload.onInsert?.(id)
          }
        : (payload.onInsert ?? prior?.onInsert),
  })
  return false
}

export function formatDiffReviewPrompt(opts: {
  path: string
  startLine?: number
  endLine?: number
  snippet: string
  comment: string
}): string {
  const range =
    opts.startLine && opts.endLine && opts.endLine !== opts.startLine
      ? `（L${opts.startLine}-L${opts.endLine}）`
      : opts.startLine
        ? `（L${opts.startLine}）`
        : ''
  const trimmedSnippet = opts.snippet.trimEnd()
  const trimmedComment = opts.comment.trim()
  return [
    `请针对 \`${opts.path}\`${range} 的改动处理以下审查意见：`,
    '',
    '```diff',
    trimmedSnippet,
    '```',
    '',
    `意见：${trimmedComment}`,
  ].join('\n')
}
