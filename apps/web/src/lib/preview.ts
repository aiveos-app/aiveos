import { createContext } from 'react'
import { registerLogoutCleanup } from './runtime'
export interface PreviewSource {
  threadId?: string
  cwd?: string
  mobile?: boolean
}
export const PreviewContext = createContext<PreviewSource | null>(null)
export function previewTarget(input: string) {
  const raw = input.trim()
  if (!/^(?:(?:http:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):)?\d{4,5}(?:[/?#][^\s\\]*)?$/i.test(raw))
    return null
  try {
    const url = new URL(
      /^\d/.test(raw) && !/^(?:127\.|0\.)/.test(raw)
        ? 'http://localhost:' + raw
        : /^http:\/\//i.test(raw)
          ? raw
          : 'http://' + raw,
    )
    const port = Number(url.port)
    if (port < 1024 || port > 65535 || url.pathname.startsWith('//')) return null
    return { port, ...(url.hostname === '[::1]' ? { ipv6: true } : {}), path: url.pathname + url.search + url.hash }
  } catch {
    return null
  }
}
export function previewAddress(target: { port: number; ipv6?: boolean }) {
  return (target.ipv6 ? '[::1]:' : '') + target.port
}
export function findPreviewLink(text: string) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal colors are ANSI escape sequences.
  const plain = text.replace(/\u001b\[[0-9;?]*[a-z]/gi, '')
  const matches = plain.match(
    /http:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{4,5}(?:[/?#][^\s<>"'，。]*)?(?!\d)/gi,
  )
  const value = matches?.at(-1)?.replace(/[),.;]+$/, '')
  return value && previewTarget(value) ? value : undefined
}
// Some mobile browsers give opaque frames device pixels while measuring their document
// in CSS pixels. Only compensate when both measured axes match that exact discrepancy.
export function previewPixelRatio(
  width: number,
  height: number,
  measuredWidth: number,
  measuredHeight: number,
  dpr: number,
) {
  return dpr >= 1.25 &&
    dpr <= 4 &&
    width >= 150 &&
    height >= 120 &&
    Number.isInteger(measuredWidth) &&
    Number.isInteger(measuredHeight) &&
    Math.abs(width / dpr - measuredWidth) <= 1 &&
    Math.abs(height / dpr - measuredHeight) <= 1
    ? dpr
    : 1
}
const MAX_RECENT_PREVIEWS = 150

class BoundedPreviewMap<K, V> extends Map<K, V> {
  constructor(private readonly maxSize: number) {
    super()
  }

  override set(key: K, value: V): this {
    if (this.has(key)) this.delete(key)
    super.set(key, value)
    while (this.size > this.maxSize) {
      const oldest = this.keys().next().value
      if (oldest === undefined) break
      this.delete(oldest)
    }
    return this
  }
}

export const recent: Map<string, number[]> = new BoundedPreviewMap(MAX_RECENT_PREVIEWS)
export function clearPreviewHistory() {
  suggestions.clear()
  recent.clear()
}
registerLogoutCleanup(clearPreviewHistory)
const suggestions = new Map<string, number[]>()
export function previewKey(runner: string, source: PreviewSource) {
  return JSON.stringify([runner, source.threadId ? 'thread' : 'cwd', source.threadId || source.cwd || ''])
}
export function rememberService(runner: string, source: PreviewSource, port: number) {
  if (source.threadId && source.cwd) rememberService(runner, { cwd: source.cwd }, port)
  const key = previewKey(runner, source)
  suggestions.set(key, [port, ...(suggestions.get(key) ?? []).filter((p) => p !== port)].slice(0, 6))
  if (suggestions.size > 150) suggestions.delete(suggestions.keys().next().value!)
}
export const services = (runner: string, source: PreviewSource) => suggestions.get(previewKey(runner, source)) ?? []
export function openMobilePreview(runner: string, target: string, source: PreviewSource) {
  window.dispatchEvent(new CustomEvent('aiveos-open-preview', { detail: { runner, target, ...source } }))
}
