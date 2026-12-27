import type { SourceToken } from './fileSyntax'

// In Vitest (SSR / Node without Worker), load `highlightFileRows` synchronously
// at module init so `renderToStaticMarkup` tests highlight immediately.
// In Vite production builds `import.meta.env.VITEST` is statically falsy, so
// Rollup dead-code-eliminates this branch and keeps `highlight.js` + `lowlight`
// exclusively inside the Web Worker bundle.
const syncHighlighter: ((path: string, rows: string[]) => SourceToken[][] | null) | null = import.meta.env.VITEST
  ? (await import('./fileSyntax')).highlightFileRows
  : null

type HighlightCallback = (rows: SourceToken[][] | null) => void

let sharedWorker: Worker | null = null
let workerFailed = false
let nextId = 0
const pending = new Map<number, HighlightCallback>()

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null
  if (sharedWorker) return sharedWorker
  try {
    const worker = new Worker(new URL('./fileEditorSyntax.worker.ts', import.meta.url), { type: 'module' })
    worker.addEventListener('message', (event: MessageEvent<{ id: number; rows: SourceToken[][] | null }>) => {
      const cb = pending.get(event.data.id)
      if (!cb) return
      pending.delete(event.data.id)
      cb(event.data.rows)
    })
    worker.addEventListener('error', () => {
      workerFailed = true
      sharedWorker = null
      for (const cb of pending.values()) cb(null)
      pending.clear()
    })
    sharedWorker = worker
    return worker
  } catch {
    workerFailed = true
    return null
  }
}

/** Synchronous highlight available only in Vitest/SSR fallback. */
export function highlightFileRowsSync(path: string, rows: string[]): SourceToken[][] | null {
  return syncHighlighter ? syncHighlighter(path, rows) : null
}

/**
 * Tokenize file rows asynchronously on a shared Web Worker so `FileBody` never
 * blocks the main thread and never pulls `highlight.js` into the main bundle.
 * Returns a cancel function.
 */
export function requestHighlightRows(path: string, text: string, onResult: HighlightCallback): () => void {
  const worker = getWorker()
  if (!worker) return () => {}
  const id = ++nextId
  pending.set(id, onResult)
  worker.postMessage({ id, path, text })
  return () => {
    pending.delete(id)
  }
}
