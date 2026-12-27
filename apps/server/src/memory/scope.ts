import path from 'node:path'

export const memoryProvider = /^(codex|claude|opencode|antigravity)$/
export const memoryRunnerId = /^[a-zA-Z0-9_-]{1,64}$/
export const memoryObjectId = /^[a-zA-Z0-9_-]{1,128}$/
export const sourceId = /^[a-zA-Z0-9_:.@-]{1,160}$/

export function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

export function workspacePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 1024 || hasControl(value)) return
  if (/^(?:[a-z]:[\\/]|\\\\[^?.])/i.test(value)) {
    const normalized = path.win32.normalize(value).toLowerCase()
    return normalized === path.win32.parse(normalized).root ? normalized : normalized.replace(/\\$/, '')
  }
  if (value.startsWith('/')) return path.posix.normalize(value).replace(/(.+)\/$/, '$1')
}
