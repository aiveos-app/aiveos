export interface ComposerInsertPayload {
  text: string
  send?: boolean
}

type Handler = (payload: ComposerInsertPayload) => boolean

const handlers: Handler[] = []
let pending: ComposerInsertPayload | null = null

export function subscribeComposerInsert(handler: Handler): () => void {
  handlers.push(handler)
  if (pending) {
    const queued = pending
    if (handler(queued)) pending = null
  }
  return () => {
    const idx = handlers.indexOf(handler)
    if (idx !== -1) handlers.splice(idx, 1)
  }
}

export function requestComposerInsert(payload: ComposerInsertPayload): boolean {
  // Try handlers in reverse registration order (most recently focused/mounted first).
  for (let i = handlers.length - 1; i >= 0; i--) {
    if (handlers[i](payload)) return true
  }
  pending = payload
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
