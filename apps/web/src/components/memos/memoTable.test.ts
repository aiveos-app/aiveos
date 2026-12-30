import { GFM, parser } from '@lezer/markdown'
import { Text } from '@codemirror/state'
import { describe, it, expect } from 'vitest'
import { alignment, changeTable, editCell, editableCell, encodeCell, pasteGrid, readTable } from './memoTable'

const markdown = parser.configure(GFM)
function parse(s: string) {
  const table = markdown.parse(s).topNode.getChild('Table')
  if (!table) throw new Error('Expected a GFM table')
  const model = readTable(table, Text.of(s.split('\n')))
  if (!model) throw new Error('No editable grid')
  return model
}
const base =
  '| 名称 | 用途 | 目标 |\n|:---|:---:|---:|\n| `A` | a\\|b | **72%** |\n| B |  | [说明](https://example.org) |'
const at = { row: 1, col: 1 }
describe('memo Markdown table transactions', () => {
  it('retains all source except the edited cell including alignment, pipes and whitespace', () => {
    const t = parse(base)
    expect(t.markers.map(alignment)).toEqual(['left', 'center', 'right'])
    expect(editableCell(t.rows[1][1]).value).toBe('a|b')
    const text = encodeCell('hello | world\nx')
    const next = editCell(t, at, text)
    expect(next).toBe(base.replace('a\\|b', 'hello \\| world<br>x'))
    expect(editableCell(parse(next).rows[1][1]).value).toBe('hello | world\nx')
  })
  it('keeps formatting and link destinations on label edits', () => {
    const { rows } = parse(base)
    expect(editableCell(rows[1][0]).format('API')).toBe('`API`')
    expect(editableCell(rows[1][2]).format('90%')).toBe('**90%**')
    expect(editableCell(rows[2][2]).format('文档')).toBe('[文档](https://example.org)')
    expect(editableCell(rows[1][2]).format('')).toBe('')
  })
  it('supports uneven rows, adjacent separators and omitted outer pipes', () => {
    const t = parse('A | B | C\n---|---|---\na||c\nX|Y')
    expect(parse(editCell(t, at, 'b')).rows[1].map((cell) => cell.raw)).toEqual(['a', 'b', 'c'])
    expect(parse(editCell(t, { row: 2, col: 2 }, 'z')).rows[2].map((cell) => cell.raw)).toEqual(['X', 'Y', 'z'])
    expect(parse(editCell(t, { row: 0, col: 0 }, '')).columns).toBe(3)
  })
  it('moves alignment markers with the column and preserves cell Markdown', () => {
    const t = parse(base)
    const shifted = changeTable(t, at, 'moveLeft')
    if (!shifted) throw new Error('Move failed')
    const result = parse(shifted.source)
    expect(result.rows[1][0].raw).toBe('a\\|b')
    expect(result.markers).toEqual([':---:', ':---', '---:'])
    expect(changeTable(result, shifted, 'moveRight')?.source).toBe(
      base.replace('|:---|:---:|---:|', '| :--- | :---: | ---: |'),
    )
  })
  it('adds, duplicates and deletes without removing the header or last column', () => {
    const t = parse(base)
    const added = changeTable(t, at, 'below')
    if (!added) throw new Error('No new row')
    expect(parse(added.source).rows[2].map((c) => c.raw)).toEqual(['', '', ''])
    expect(changeTable(t, { row: 0, col: 0 }, 'deleteRow')).toBeNull()
    expect(changeTable(parse('| a |\n|---|\n| 1 |'), { row: 1, col: 0 }, 'deleteColumn')).toBeNull()
    const copy = changeTable(t, at, 'duplicateColumn')
    if (!copy) throw new Error('No duplicate')
    expect(parse(copy.source).rows[1][2].raw).toBe('a\\|b')
    expect(changeTable(t, at, 'center')?.source).toContain(':---:')
  })
  it('expands TSV ranges and escapes pasted delimiters', () => {
    const text = pasteGrid(parse(base), at, 'v1\tX|Y\t123\r\nv2\tB\t456\r\nv3\tC\t789\r\n')
    if (!text) throw new Error('No paste')
    const t = parse(text)
    expect(t.columns).toBe(4)
    expect(t.rows[1].map((cell) => cell.raw)).toEqual(['`A`', 'v1', 'X\\|Y', '123'])
    expect(t.rows[3][3].raw).toBe('789')
    expect(pasteGrid(t, at, 'a\t'.repeat(14000))).toBeNull()
  })
})
