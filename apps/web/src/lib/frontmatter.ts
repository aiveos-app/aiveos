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
const ALIAS_VALUE = /^\*[^\s[\]{},]+$/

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

function parseTopLevelKey(line: string): { key: string; rest: string } | null {
  if (line.startsWith('"')) {
    const parsed = parseDoubleQuoted(line)
    if (!parsed) return null
    const afterKey = parsed.rest.trimStart()
    if (!afterKey.startsWith(':')) return null
    const afterColon = afterKey.slice(1)
    if (afterColon.length > 0 && afterColon[0] !== ' ' && afterColon[0] !== '\t') return null
    return { key: parsed.value, rest: afterColon }
  }
  if (line.startsWith("'")) {
    const parsed = parseSingleQuoted(line)
    if (!parsed) return null
    const afterKey = parsed.rest.trimStart()
    if (!afterKey.startsWith(':')) return null
    const afterColon = afterKey.slice(1)
    if (afterColon.length > 0 && afterColon[0] !== ' ' && afterColon[0] !== '\t') return null
    return { key: parsed.value, rest: afterColon }
  }

  // Plain key: find first `:` followed by space, tab, or end-of-line.
  for (let idx = 0; idx < line.length; idx++) {
    if (line[idx] === ':' && (idx + 1 === line.length || line[idx + 1] === ' ' || line[idx + 1] === '\t')) {
      const key = line.slice(0, idx).trimEnd()
      if (!key) return null
      return { key, rest: line.slice(idx + 1) }
    }
  }
  return null
}

function parseDoubleQuoted(input: string): { value: string; rest: string } | null {
  if (input[0] !== '"') return null
  let out = ''
  for (let i = 1; i < input.length; i++) {
    const ch = input[i]
    if (ch === '\\') {
      if (i + 1 >= input.length) return null
      const next = input[++i]
      switch (next) {
        case 'n':
          out += '\n'
          break
        case 'r':
          out += '\r'
          break
        case 't':
          out += '\t'
          break
        case '"':
          out += '"'
          break
        case '\\':
          out += '\\'
          break
        case '/':
          out += '/'
          break
        case '0':
          out += '\0'
          break
        case 'u': {
          const hex = input.slice(i + 1, i + 5)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null
          out += String.fromCharCode(Number.parseInt(hex, 16))
          i += 4
          break
        }
        default:
          out += next
      }
      continue
    }
    if (ch === '"') {
      return { value: out, rest: input.slice(i + 1) }
    }
    out += ch
  }
  return null
}

function parseSingleQuoted(input: string): { value: string; rest: string } | null {
  if (input[0] !== "'") return null
  let out = ''
  for (let i = 1; i < input.length; i++) {
    if (input[i] === "'") {
      if (input[i + 1] === "'") {
        out += "'"
        i += 1
        continue
      }
      return { value: out, rest: input.slice(i + 1) }
    }
    out += input[i]
  }
  return null
}

function stripInlineComment(input: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inDouble) {
      if (ch === '\\') i += 1
      else if (ch === '"') inDouble = false
    } else if (inSingle) {
      if (ch === "'" && input[i + 1] === "'") i += 1
      else if (ch === "'") inSingle = false
    } else if (ch === '"') {
      inDouble = true
    } else if (ch === "'") {
      inSingle = true
    } else if (ch === '#' && (i === 0 || input[i - 1] === ' ' || input[i - 1] === '\t')) {
      return input.slice(0, i)
    }
  }
  return input
}

function normalizePlainScalar(value: string): string {
  if (value === 'null' || value === 'Null' || value === 'NULL' || value === '~') return ''
  return value
}

function collectFlowValue(
  lines: string[],
  startIndex: number,
  initial: string,
  openChar: '[' | '{',
  closeChar: ']' | '}',
): { raw: string; nextIndex: number } | null {
  let combined = initial
  let idx = startIndex
  while (true) {
    const scan = scanBalancedFlow(combined, openChar, closeChar)
    if (scan === 'invalid') return null
    if (scan !== 'incomplete') {
      const trailing = stripInlineComment(combined.slice(scan)).trim()
      if (trailing !== '') return null
      return { raw: combined.slice(0, scan), nextIndex: idx + 1 }
    }
    idx += 1
    if (idx >= lines.length) return null
    combined += `\n${lines[idx]}`
  }
}

function scanBalancedFlow(input: string, openChar: '[' | '{', closeChar: ']' | '}'): number | 'incomplete' | 'invalid' {
  let depth = 0
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inDouble) {
      if (ch === '\\') i += 1
      else if (ch === '"') inDouble = false
      continue
    }
    if (inSingle) {
      if (ch === "'" && input[i + 1] === "'") i += 1
      else if (ch === "'") inSingle = false
      continue
    }
    if (ch === '"') {
      inDouble = true
    } else if (ch === "'") {
      inSingle = true
    } else if (ch === '#' && (i === 0 || input[i - 1] === ' ' || input[i - 1] === '\t')) {
      const nl = input.indexOf('\n', i)
      if (nl === -1) break
      i = nl
    } else if (ch === openChar) {
      depth += 1
    } else if (ch === closeChar) {
      depth -= 1
      if (depth === 0) return i + 1
      if (depth < 0) return 'invalid'
    }
  }
  return 'incomplete'
}

function parseFlowSequence(raw: string): string | string[] | 'invalid' {
  const inner = raw.slice(1, -1).trim()
  if (!inner) return []

  const items: string[] = []
  let i = 0
  while (i < inner.length) {
    while (i < inner.length && /[\s]/.test(inner[i])) i += 1
    if (i >= inner.length) break

    const ch = inner[i]
    // Nested flow collection -> keep source form rather than flattening.
    if (ch === '[' || ch === '{') {
      return raw
    }

    if (ch === '"' || ch === "'") {
      const parsed = ch === '"' ? parseDoubleQuoted(inner.slice(i)) : parseSingleQuoted(inner.slice(i))
      if (!parsed) return 'invalid'
      items.push(parsed.value)
      i = inner.length - parsed.rest.length
      while (i < inner.length && /[\s]/.test(inner[i])) i += 1
      if (i < inner.length) {
        if (inner[i] !== ',') return 'invalid'
        i += 1
      }
      continue
    }

    const start = i
    while (i < inner.length && inner[i] !== ',') {
      if (inner[i] === '[' || inner[i] === '{' || inner[i] === ']' || inner[i] === '}') return 'invalid'
      i += 1
    }
    const token = inner.slice(start, i).trim()
    // Inline mapping inside a sequence (`[{a: 1}]` or `[a: 1]`) -> source form
    if (/:\s/.test(token)) return raw
    if (ALIAS_VALUE.test(token)) return raw
    items.push(normalizePlainScalar(token))
    if (i < inner.length && inner[i] === ',') i += 1
  }

  return items
}

function parseBlockScalar(lines: string[], style: '|' | '>', chomp: '' | '-' | '+', explicitIndent: number): string {
  // Determine block indentation
  let indent = explicitIndent
  if (indent === 0) {
    for (const line of lines) {
      if (line.trim() !== '') {
        indent = line.length - line.trimStart().length
        break
      }
    }
  }

  // Trim trailing empty lines while remembering count for `+` chomping
  let contentEnd = lines.length
  while (contentEnd > 0 && lines[contentEnd - 1].trim() === '') {
    contentEnd -= 1
  }

  const trailingBlanks = lines.length - contentEnd
  if (contentEnd === 0) {
    return chomp === '+' ? '\n'.repeat(trailingBlanks) : ''
  }

  const stripped = lines.slice(0, contentEnd).map((line) => {
    if (line.trim() === '') return ''
    return line.length >= indent ? line.slice(indent) : line.trimStart()
  })

  let result: string
  if (style === '|') {
    result = stripped.join('\n')
  } else {
    // Folded block scalar (`>`)
    const parts: string[] = []
    for (let idx = 0; idx < stripped.length; idx++) {
      const current = stripped[idx]
      if (idx === 0) {
        parts.push(current)
        continue
      }
      const prev = stripped[idx - 1]
      const currentMoreIndented = /^[ \t]/.test(current)
      const prevMoreIndented = /^[ \t]/.test(prev)
      if (current === '' || prev === '' || currentMoreIndented || prevMoreIndented) {
        parts.push('\n', current)
      } else {
        parts.push(' ', current)
      }
    }
    result = parts.join('')
  }

  if (chomp === '-') return result
  if (chomp === '+') return result + '\n'.repeat(1 + trailingBlanks)
  return `${result}\n`
}

function parseIndentedBlock(lines: string[]): string | string[] | 'invalid' {
  // Trim leading/trailing blank lines
  let first = 0
  while (first < lines.length && (lines[first].trim() === '' || lines[first].trim().startsWith('#'))) {
    first += 1
  }
  if (first >= lines.length) return ''

  let last = lines.length - 1
  while (last >= first && lines[last].trim() === '') {
    last -= 1
  }

  const slice = lines.slice(first, last + 1)
  const blockIndent = slice[0].length - slice[0].trimStart().length
  const indentPrefix = slice[0].slice(0, blockIndent)
  const dedented = slice.map((line) => (line.startsWith(indentPrefix) ? line.slice(blockIndent) : line))

  // Check if it's a block sequence (every non-empty, non-comment line at indent 0 starts with `-`)
  if (/^-(?:[ \t]|$)/.test(dedented[0])) {
    const items: string[] = []
    let allFlatScalars = true

    for (let idx = 0; idx < dedented.length; idx++) {
      const line = dedented[idx]
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue

      if (/^[ \t]/.test(line)) {
        // Continuation or nested structure inside sequence item
        allFlatScalars = false
        continue
      }
      if (!/^-(?:[ \t]|$)/.test(line)) {
        return 'invalid'
      }

      const itemRaw = line.slice(1).trimStart()
      const itemTrimmed = stripInlineComment(itemRaw).trim()
      if (!itemTrimmed) {
        allFlatScalars = false
        continue
      }
      if (itemRaw.startsWith('"')) {
        const parsed = parseDoubleQuoted(itemRaw)
        if (!parsed || stripInlineComment(parsed.rest).trim() !== '') return 'invalid'
        items.push(parsed.value)
      } else if (itemRaw.startsWith("'")) {
        const parsed = parseSingleQuoted(itemRaw)
        if (!parsed || stripInlineComment(parsed.rest).trim() !== '') return 'invalid'
        items.push(parsed.value)
      } else if (
        itemRaw.startsWith('[') ||
        itemRaw.startsWith('{') ||
        ALIAS_VALUE.test(itemTrimmed) ||
        /^[^:\s]+:(?:[ \t]|$)/.test(itemTrimmed) ||
        /^[|>][+-]?[1-9]?[+-]?$/.test(itemTrimmed)
      ) {
        allFlatScalars = false
      } else {
        items.push(normalizePlainScalar(itemTrimmed))
      }
    }

    if (allFlatScalars) return items
    return dedented.join('\n').trimEnd()
  }

  // Nested mapping or structured value: keep dedented source form.
  // Still catch obvious syntax errors like unclosed quotes or unclosed flow brackets.
  for (const line of dedented) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (hasUnclosedQuoteOnLine(trimmed)) return 'invalid'
  }
  return dedented.join('\n').trimEnd()
}

function hasUnclosedQuoteOnLine(line: string): boolean {
  const colonIdx = line.indexOf(':')
  const valuePart = colonIdx >= 0 ? line.slice(colonIdx + 1).trimStart() : line
  if (valuePart.startsWith('"')) return !parseDoubleQuoted(valuePart)
  if (valuePart.startsWith("'")) return !parseSingleQuoted(valuePart)
  return false
}
