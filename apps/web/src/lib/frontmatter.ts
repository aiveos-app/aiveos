import { collectFlowValue, parseFlowSequence, parseIndentedBlock } from './frontmatter/collections'
import {
  ALIAS_VALUE,
  normalizePlainScalar,
  parseBlockScalar,
  parseDoubleQuoted,
  parseSingleQuoted,
  parseTopLevelKey,
  stripInlineComment,
} from './frontmatter/scalars'

export interface FrontmatterEntry {
  key: string
  /** A scalar, a flat list, or the original YAML for a structured value. */
  value: string | string[]
}

export type ParsedDocument = { body: string } & ({ meta: FrontmatterEntry[] } | { meta: null; raw: string })

const FENCE = /^(?:---|\.\.\.)[ \t]*$/
const MAPPING_LINE = /^[^\s#].*?:(?:[ \t]|$)/m
const BLOCK_SCALAR_HEADER = /^([|>])([+-]?)([1-9]?)([+-]?)[ \t]*(?:#.*)?$/
const ANCHOR_PREFIX = /^&[^\s[\]{},]+(?:[ \t]+|$)/

/** Split a leading YAML mapping without ever consuming a partially read header. */
export function splitFrontmatter(text: string): ParsedDocument | null {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const lines = source.split(/\r?\n/)
  if (!/^---[ \t]*$/.test(lines[0])) return null

  const end = lines.findIndex((line, index) => index > 0 && FENCE.test(line))
  if (end < 0) return null

  const raw = lines.slice(1, end).join('\n')
  const body = lines.slice(end + 1).join('\n')
  const parsed = parseYamlMapping(raw)

  // A horizontal rule around prose is still Markdown. An invalid mapping is
  // shown verbatim, so a valid field cannot hide an earlier malformed field.
  if (parsed === 'invalid' || parsed === 'not-map') {
    return MAPPING_LINE.test(raw) ? { meta: null, raw, body } : null
  }

  return parsed.length ? { meta: parsed, body } : null
}

function parseYamlMapping(raw: string): FrontmatterEntry[] | 'invalid' | 'not-map' {
  const lines = raw.split('\n')
  const entries: FrontmatterEntry[] = []
  const seenKeys = new Set<string>()
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      i += 1
      continue
    }

    // Top-level mapping keys must start at column 0.
    if (/^[ \t]/.test(line)) {
      return entries.length > 0 ? 'invalid' : 'not-map'
    }

    // Complex keys (`? ...`) or top-level sequences (`- ...`) are not flat scalar-keyed maps.
    if (/^\?(?:[ \t]|$)/.test(line)) return 'invalid'
    if (/^-(?:[ \t]|$)/.test(line)) return entries.length > 0 ? 'invalid' : 'not-map'

    const parsedKey = parseTopLevelKey(line)
    if (!parsedKey) {
      // Unclosed quote or malformed key line vs plain prose
      return entries.length > 0 || line.startsWith('"') || line.startsWith("'") ? 'invalid' : 'not-map'
    }

    const { key, rest } = parsedKey
    if (seenKeys.has(key)) return 'invalid'
    seenKeys.add(key)

    const trimmedRest = stripInlineComment(rest).trim()
    let effectiveRest = rest.trimStart()

    // Handle optional anchor prefix (`&anchor ...`) without expanding aliases.
    const anchorMatch = ANCHOR_PREFIX.exec(effectiveRest)
    if (anchorMatch) {
      effectiveRest = effectiveRest.slice(anchorMatch[0].length)
    }

    const effectiveTrimmed = stripInlineComment(effectiveRest).trim()

    // Case 1: Block scalar (`|` or `>`)
    const blockHeader = BLOCK_SCALAR_HEADER.exec(effectiveRest.trim())
    if (blockHeader) {
      const style = blockHeader[1] as '|' | '>'
      const chomp = (blockHeader[2] || blockHeader[4] || '') as '' | '-' | '+'
      const explicitIndent = blockHeader[3] ? Number(blockHeader[3]) : 0
      const start = i + 1
      let end = start
      while (end < lines.length && (lines[end].trim() === '' || /^[ ]+/.test(lines[end]))) {
        end += 1
      }
      const value = parseBlockScalar(lines.slice(start, end), style, chomp, explicitIndent)
      entries.push({ key, value })
      i = end
      continue
    }

    // Case 2: Empty inline value -> check indented block (sequence, nested map, or empty scalar)
    if (!effectiveTrimmed && !trimmedRest) {
      const start = i + 1
      let end = start
      while (end < lines.length) {
        const nextLine = lines[end]
        if (nextLine.trim() === '') {
          end += 1
          continue
        }
        if (/^[ ]+/.test(nextLine)) {
          end += 1
          continue
        }
        // YAML allows zero-indented sequence items under a mapping key (`tags:\n- a\n- b`).
        if (/^-(?:[ \t]|$)/.test(nextLine)) {
          end += 1
          continue
        }
        break
      }
      const blockLines = lines.slice(start, end)
      const parsedBlock = parseIndentedBlock(blockLines)
      if (parsedBlock === 'invalid') return 'invalid'
      entries.push({ key, value: parsedBlock })
      i = end
      continue
    }

    // Case 3: Alias (`*anchor`) -> keep as source verbatim without expansion
    if (ALIAS_VALUE.test(effectiveTrimmed)) {
      entries.push({ key, value: effectiveTrimmed })
      i += 1
      continue
    }

    // Case 4: Flow sequence (`[...]`) — may span multiple lines
    if (effectiveRest.startsWith('[')) {
      const collected = collectFlowValue(lines, i, effectiveRest, '[', ']')
      if (!collected) return 'invalid'
      const parsedSeq = parseFlowSequence(collected.raw)
      if (parsedSeq === 'invalid') return 'invalid'
      entries.push({ key, value: parsedSeq })
      i = collected.nextIndex
      continue
    }

    // Case 5: Flow mapping (`{...}`) — may span multiple lines
    if (effectiveRest.startsWith('{')) {
      const collected = collectFlowValue(lines, i, effectiveRest, '{', '}')
      if (!collected) return 'invalid'
      entries.push({ key, value: collected.raw.trimEnd() })
      i = collected.nextIndex
      continue
    }

    // Case 6: Double-quoted scalar
    if (effectiveRest.startsWith('"')) {
      const parsedStr = parseDoubleQuoted(effectiveRest)
      if (!parsedStr || stripInlineComment(parsedStr.rest).trim() !== '') return 'invalid'
      entries.push({ key, value: parsedStr.value })
      i += 1
      continue
    }

    // Case 7: Single-quoted scalar
    if (effectiveRest.startsWith("'")) {
      const parsedStr = parseSingleQuoted(effectiveRest)
      if (!parsedStr || stripInlineComment(parsedStr.rest).trim() !== '') return 'invalid'
      entries.push({ key, value: parsedStr.value })
      i += 1
      continue
    }

    // Case 8: Plain scalar (possibly with indented continuation lines)
    let end = i + 1
    const continuation: string[] = [effectiveTrimmed]
    while (end < lines.length && /^[ ]+/.test(lines[end]) && lines[end].trim() !== '') {
      const cont = stripInlineComment(lines[end]).trim()
      if (cont) continuation.push(cont)
      end += 1
    }
    const combined = continuation.join(' ')
    entries.push({ key, value: normalizePlainScalar(combined) })
    i = end
  }

  return entries
}
