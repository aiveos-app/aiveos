import type { syntaxTree } from '@codemirror/language'
import type { Text } from '@codemirror/state'

export type MarkdownNode = ReturnType<typeof syntaxTree>['topNode']
export type CellPosition = { row: number; col: number }
export type TableAction =
  | 'above'
  | 'below'
  | 'before'
  | 'after'
  | 'deleteRow'
  | 'deleteColumn'
  | 'left'
  | 'center'
  | 'right'
  | 'up'
  | 'down'
  | 'moveLeft'
  | 'moveRight'
  | 'duplicateRow'
  | 'duplicateColumn'

interface TableCell {
  node?: MarkdownNode
  raw: string
  start: number
  end: number
}

const MAX_CELLS = 12000

// Lezer omits empty TableCell nodes but keeps their bounding delimiters.
function cellsIn(row: MarkdownNode, doc: Text, base: number) {
  const cells: TableCell[] = []
  let start = row.from
  let node: MarkdownNode | undefined
  function append(end: number) {
    const at = node?.from ?? Math.min(start + 1, end)
    cells.push({
      node,
      raw: node ? doc.sliceString(node.from, node.to) : '',
      start: at - base,
      end: (node?.to ?? at) - base,
    })
  }
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === 'TableCell') node = child
    if (child.name !== 'TableDelimiter') continue
    if (child.from > row.from) append(child.from)
    start = child.to
    node = undefined
  }
  if (node) append(row.to)
  return cells
}

export function readTable(node: MarkdownNode, doc: Text) {
  const delimiter = node.getChild('TableDelimiter')
  if (!delimiter) return null
  const markers = doc
    .sliceString(delimiter.from, delimiter.to)
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean)
  const prefix = doc.sliceString(doc.lineAt(delimiter.from).from, delimiter.from)
  const rows: TableCell[][] = []
  let columns = markers.length
  for (let row = node.firstChild; row; row = row.nextSibling) {
    if (row.name !== 'TableHeader' && row.name !== 'TableRow') continue
    const cells = cellsIn(row, doc, node.from)
    columns = Math.max(columns, cells.length)
    rows.push(cells)
    // Bound sparse tables before allocating a rectangular grid.
    if (rows.length * columns > MAX_CELLS) return null
  }
  if (!rows.length || !columns) return null
  return { rows, columns, markers, prefix, doc, source: doc.sliceString(node.from, node.to) }
}

export type MemoTable = NonNullable<ReturnType<typeof readTable>>

export function alignment(marker = '') {
  return marker.endsWith(':') ? (marker.startsWith(':') ? 'center' : 'right') : 'left'
}

export function encodeCell(value: string) {
  // Preserve existing escaped pipes. An odd trailing backslash must not
  // consume the next separator when editing compact Markdown tables.
  return value
    .replace(/\r\n?|\n/g, '<br>')
    .replace(/(\\*)\|/g, (_, slashes: string) => slashes + (slashes.length % 2 ? '|' : '\\|'))
}

export function editableCell(cell?: TableCell) {
  const raw = cell?.raw ?? ''
  const child = cell?.node?.firstChild
  let before = '',
    after = '',
    kind = ''
  if (child && child.from === cell?.node?.from && child.to === cell.node.to && child.firstChild && child.lastChild) {
    const first = child.firstChild
    const last = child.name === 'Link' ? child.getChildren('LinkMark')[1] : child.lastChild
    if (last && ['StrongEmphasis', 'InlineCode', 'Strikethrough', 'Emphasis', 'Link'].includes(child.name)) {
      before = raw.slice(0, first.to - child.from)
      after = raw.slice(last.from - child.from)
      kind = child.name
    }
  }
  const body = raw.slice(before.length, raw.length - after.length).replaceAll('\\|', '|')
  const value = kind === 'InlineCode' ? body : body.replace(/<br\s*\/?>/gi, '\n')
  return {
    value,
    kind,
    format: (next: string) => (next === value ? raw : next ? before + encodeCell(next) + after : ''),
  }
}

function matrix(t: MemoTable) {
  return t.rows.map((row) => Array.from({ length: t.columns }, (_, i) => row[i]?.raw ?? ''))
}

function serialize(t: MemoTable, rows: string[][], markers = t.markers) {
  const lines = rows.map((row) => `| ${row.join(' | ')} |`)
  const separator = Array.from({ length: rows[0].length }, (_, i) => markers[i] ?? '---')
  lines.splice(1, 0, `| ${separator.join(' | ')} |`)
  return lines.join(`\n${t.prefix}`)
}

export function editCell(t: MemoTable, { row, col }: CellPosition, raw: string) {
  const cell = t.rows[row]?.[col]
  if (!t.rows[row] || col >= t.columns) return t.source
  if (cell?.raw === raw) return t.source
  // An unframed first/last cell cannot be emptied without making a delimiter
  // ambiguous. Missing cells also need explicit pipes.
  const edge = cell && (col === 0 || col === t.columns - 1)
  const line = cell?.node && t.doc.lineAt(cell.node.from)
  const framed = line?.text.trim().startsWith('|') && line.text.trim().endsWith('|')
  if (cell && !(edge && !raw.trim() && !framed)) {
    const tail = t.source.slice(cell.end)
    const pad = tail.startsWith('|') && (raw.match(/\\+$/)?.[0].length ?? 0) % 2 ? ' ' : ''
    return t.source.slice(0, cell.start) + raw + pad + tail
  }
  const rows = matrix(t)
  rows[row][col] = raw
  return serialize(t, rows)
}

export function changeTable(t: MemoTable, at: CellPosition, action: TableAction) {
  const rows = matrix(t)
  const markers = Array.from({ length: t.columns }, (_, i) => t.markers[i] ?? '---')
  let { row, col } = at
  if (!rows[row] || col >= t.columns) return null
  switch (action) {
    case 'above':
    case 'below':
    case 'duplicateRow': {
      const copy = action === 'duplicateRow' ? [...rows[row]] : Array(t.columns).fill('')
      row = Math.max(1, row + (action === 'above' ? 0 : 1))
      rows.splice(row, 0, copy)
      break
    }
    case 'before':
    case 'after':
    case 'duplicateColumn': {
      const dest = col + (action === 'before' ? 0 : 1)
      const copy = action === 'duplicateColumn'
      for (const [i, cells] of rows.entries()) cells.splice(dest, 0, copy ? cells[col] : i === 0 ? '新列' : '')
      markers.splice(dest, 0, copy ? markers[col] : '---')
      col = dest
      break
    }
    case 'deleteRow':
      if (row === 0) return null
      rows.splice(row, 1)
      row = Math.min(row, rows.length - 1)
      break
    case 'deleteColumn':
      if (t.columns === 1) return null
      for (const cells of rows) cells.splice(col, 1)
      markers.splice(col, 1)
      col = Math.min(col, markers.length - 1)
      break
    case 'up':
    case 'down': {
      const dest = row + (action === 'up' ? -1 : 1)
      if (!row || dest < 1 || dest >= rows.length) return null
      rows.splice(dest, 0, ...rows.splice(row, 1))
      row = dest
      break
    }
    case 'moveLeft':
    case 'moveRight': {
      const dest = col + (action === 'moveLeft' ? -1 : 1)
      if (dest < 0 || dest >= t.columns) return null
      for (const cells of [...rows, markers]) cells.splice(dest, 0, ...cells.splice(col, 1))
      col = dest
      break
    }
    default:
      markers[col] = { left: ':---', right: '---:', center: ':---:' }[action]
  }
  if (rows.length * markers.length > MAX_CELLS) return null
  return { source: serialize(t, rows, markers), row, col }
}

export function pasteGrid(t: MemoTable, at: CellPosition, text: string) {
  const incoming = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n$/, '')
    .split('\n')
    .map((line) => line.split('\t'))
  const width = incoming.reduce((w, row) => Math.max(w, at.col + row.length), t.columns)
  const height = Math.max(t.rows.length, at.row + incoming.length)
  if (width * height > MAX_CELLS) return null
  const rows = Array.from({ length: height }, (_, r) =>
    Array.from({ length: width }, (_, c) => {
      const value = incoming[r - at.row]?.[c - at.col]
      return value === undefined ? (t.rows[r]?.[c]?.raw ?? '') : encodeCell(value)
    }),
  )
  return serialize(t, rows)
}
