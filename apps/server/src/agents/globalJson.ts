import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { applyEdits, getNodeValue, modify, parseTree, type ParseError } from 'jsonc-parser'
import { resolveInside } from '../files/workspace.js'
import { CodexGlobalError, writeGlobalFile } from './codexGlobal.js'

export type JsonObject = Record<string, unknown>

export function jsonObject(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export function globalRevision(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export interface GlobalJsonFile {
  directory: string
  file: string
  raw: string | null
  data: JsonObject
  strict: boolean
}

export function readGlobalJson(directory: string, name: string, strict = false): GlobalJsonFile {
  const file = resolveInside([directory], path.join(directory, name))
  const invalid = new CodexGlobalError('codex_global_config_invalid')
  try {
    const info = fs.statSync(file)
    if (!info.isFile() || info.size > 32 * 1024 * 1024) throw invalid
    const raw = fs.readFileSync(file, 'utf8')
    const errors: ParseError[] = []
    const tree = parseTree(raw.replace(/^\uFEFF/, ''), errors, {
      allowTrailingComma: !strict,
      disallowComments: strict,
    })
    const data: unknown = tree && getNodeValue(tree)
    if (errors.length || !jsonObject(data)) throw invalid
    return { directory, file, raw, data, strict }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { directory, file, raw: null, data: {}, strict }
    throw error
  }
}

export function editGlobalJson(doc: GlobalJsonFile, edits: [string[], unknown][], expectedRevision: string): void {
  if (expectedRevision !== globalRevision([doc.file, doc.raw])) throw new CodexGlobalError('codex_global_changed', 409)
  const raw = doc.raw ?? '{}\n'
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const options = { formattingOptions: { insertSpaces: true, tabSize: 2, eol } }
  let text = raw.replace(/^\uFEFF/, '')
  for (const [keys, value] of edits) text = applyEdits(text, modify(text, keys, value, options))
  if (raw.startsWith('\uFEFF')) text = '\uFEFF' + text
  if (readGlobalJson(doc.directory, path.basename(doc.file), doc.strict).raw !== doc.raw)
    throw new CodexGlobalError('codex_global_changed', 409)
  if (text !== doc.raw) writeGlobalFile(doc.directory, doc.file, Buffer.from(text, 'utf8'))
}
