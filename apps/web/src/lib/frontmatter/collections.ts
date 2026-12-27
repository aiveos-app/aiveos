import {
  ALIAS_VALUE,
  hasUnclosedQuoteOnLine,
  normalizePlainScalar,
  parseDoubleQuoted,
  parseSingleQuoted,
  stripInlineComment,
} from './scalars'

export function collectFlowValue(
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

export function parseFlowSequence(raw: string): string | string[] | 'invalid' {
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

export function parseIndentedBlock(lines: string[]): string | string[] | 'invalid' {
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
