import type { FileChange } from '@aiveos/protocol'

export interface DiffLine {
  kind: 'add' | 'del' | 'hunk' | 'meta' | 'context'
  text: string
  oldLine?: number
  newLine?: number
}

export interface DiffSection {
  header: string
  body: string
}

function classify(line: string): DiffLine['kind'] {
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+++') || line.startsWith('---')) return 'meta'
  if (
    line.startsWith('diff ') ||
    line.startsWith('index ') ||
    line.startsWith('new file ') ||
    line.startsWith('deleted file ')
  )
    return 'meta'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'context'
}

export function parseDiffLines(text: string): DiffLine[] {
  const rawLines = text.split(/\r?\n/)
  if (rawLines.at(-1) === '') rawLines.pop()
  let oldNum = 0
  let newNum = 0
  let inHunk = false
  return rawLines.map((raw) => {
    if (raw.startsWith('\\ ')) return { kind: 'meta', text: raw }
    const kind = inHunk && raw.startsWith('+') ? 'add' : inHunk && raw.startsWith('-') ? 'del' : classify(raw)
    if (kind === 'hunk') {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
      if (m) {
        oldNum = Number(m[1])
        newNum = Number(m[2])
        inHunk = true
      }
      return { kind, text: raw }
    }
    if (!inHunk || kind === 'meta') return { kind, text: raw }
    if (kind === 'add') return { kind, text: raw, newLine: newNum++ }
    if (kind === 'del') return { kind, text: raw, oldLine: oldNum++ }
    return { kind, text: raw, oldLine: oldNum++, newLine: newNum++ }
  })
}

export function resolveDiffFilePath(filePath: string, root?: string): string {
  if (!root || /^([a-zA-Z]:[\\/]|\/)/.test(filePath)) return filePath
  const sep = root.includes('\\') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${sep}${filePath.replace(/^[\\/]+/, '')}`
}

export const lineClass: Record<DiffLine['kind'], string> = {
  add: 'bg-success/15 text-success border-l-2 border-success',
  del: 'bg-destructive/15 text-destructive border-l-2 border-destructive',
  hunk: 'bg-primary/15 text-primary border-l-2 border-primary/60 font-semibold',
  meta: 'text-muted-foreground bg-secondary',
  context: 'text-muted-foreground',
}

export const changeLabel: Record<FileChange['kind'], string> = {
  add: '新增',
  delete: '删除',
  update: '修改',
}

/** Prefer the target path in the diff metadata, using the source for deletions. */
export function fileLabel(file: DiffSection): string {
  const metadata = `${file.header}\n${file.body}`.split(/^@@/m, 1)[0]
  const renamed = /^(?:rename to |copy to )(.+)$/m.exec(metadata)?.[1].trim()
  if (renamed) return renamed.replace(/^"|"$/g, '')
  const from = /^--- (.+)$/m.exec(metadata)?.[1].split('\t')[0].trim()
  const to = /^\+\+\+ (.+)$/m.exec(metadata)?.[1].split('\t')[0].trim()
  const path = to && to !== '/dev/null' ? to : from
  if (path && path !== '/dev/null') {
    return path.replace(/^"|"$/g, '').replace(/^[ab]\//, '')
  }
  const header = file.header.replace(/^diff --git /, '')
  return header.replace(/^a\/(.+) b\/\1$/, '$1').replace(/^"a\/(.+)" "b\/\1"$/, '$1')
}
