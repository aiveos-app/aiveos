export const ALIAS_VALUE = /^\*[^\s[\]{},]+$/

export function parseTopLevelKey(line: string): { key: string; rest: string } | null {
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

export function parseDoubleQuoted(input: string): { value: string; rest: string } | null {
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

export function parseSingleQuoted(input: string): { value: string; rest: string } | null {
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

export function stripInlineComment(input: string): string {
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

export function normalizePlainScalar(value: string): string {
  if (value === 'null' || value === 'Null' || value === 'NULL' || value === '~') return ''
  return value
}

export function parseBlockScalar(
  lines: string[],
  style: '|' | '>',
  chomp: '' | '-' | '+',
  explicitIndent: number,
): string {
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

export function hasUnclosedQuoteOnLine(line: string): boolean {
  const colonIdx = line.indexOf(':')
  const valuePart = colonIdx >= 0 ? line.slice(colonIdx + 1).trimStart() : line
  if (valuePart.startsWith('"')) return !parseDoubleQuoted(valuePart)
  if (valuePart.startsWith("'")) return !parseSingleQuoted(valuePart)
  return false
}
