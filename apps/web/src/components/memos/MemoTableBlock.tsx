import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Pencil } from 'lucide-react'
import { type BlockEditor, useBlockEscape } from './blockEditor'
import {
  alignment,
  changeTable,
  editableCell,
  editCell,
  pasteGrid,
  type CellPosition,
  type MemoTable,
  type TableAction,
} from './memoTable'
import { TableActions, type MenuPoint } from './TableActions'
import { TableCellText } from './TableCellText'
import './memo-table.css'

interface Edit extends CellPosition {
  initial: string
  base?: MemoTable
  expected: string
  text: string
  caret: number
  field: ReturnType<typeof editableCell>
  mobile: boolean
}
const same = (a: CellPosition | null, b: CellPosition) => a?.row === b.row && a.col === b.col

function caretAt(event: MouseEvent, el: HTMLElement) {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  const { clientX: x, clientY: y } = event
  const pos = doc.caretPositionFromPoint?.(x, y)
  const old = pos ? null : doc.caretRangeFromPoint?.(x, y)
  const node = pos?.offsetNode ?? old?.startContainer
  if (!node || !el.contains(node)) return el.textContent?.length ?? 0
  const range = document.createRange()
  range.selectNodeContents(el)
  range.setEnd(node, pos?.offset ?? old?.startOffset ?? 0)
  return range.toString().length
}

export function MemoTableBlock({ table, editor }: { table: MemoTable; editor: BlockEditor }) {
  const { rows, columns, source } = table
  const grid = useRef<HTMLTableElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const [selected, select] = useState<CellPosition | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [mobile, setMobile] = useState(false)
  const [widths, setWidths] = useState<number[]>([])
  const [point, setPoint] = useState<MenuPoint | null>(null)
  const [notice, setNotice] = useState('')
  const [page, setPage] = useState(1)
  const current = selected && selected.row < rows.length && selected.col < columns ? selected : null
  const at = current ?? { row: rows.length - 1, col: columns - 1 }
  const active = edit?.expected === source ? edit : null
  const portal = editor.host.closest('.memo-cm-host')
  const narrow = () => !!grid.current && (grid.current.parentElement?.clientWidth ?? 0) < 560
  const label = [rows[at.row]?.[0]?.raw, rows[0]?.[at.col]?.raw].filter(Boolean).join(' / ').replaceAll('`', '')

  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(''), 2100)
    return () => clearTimeout(id)
  }, [notice])

  useEffect(() => {
    if (!current) return
    const outside = (event: Event) => {
      const el = event.target
      if (
        !(el instanceof Element) ||
        editor.host.contains(el) ||
        el.closest('.memo-cell-sheet,[role=menu],[role=alertdialog]')
      )
        return
      select(null)
      setEdit(null)
      setWidths([])
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [editor.host, current])

  const indices = Array.from({ length: columns }, (_, i) => i)
  const row = active?.row,
    col = active?.col
  useLayoutEffect(() => {
    const field = input.current
    if (!field) return
    field.focus({ preventScroll: true })
    const start = Math.min(field.value.length, edit?.caret ?? 0)
    field.setSelectionRange(start, start)
    const td = grid.current?.rows[row ?? 0]?.cells[col ?? 0]
    td?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [row, col, edit?.caret])

  function begin(pos: CellPosition, phone: boolean, caret = Number.MAX_SAFE_INTEGER) {
    const cell = rows[pos.row]?.[pos.col]
    const field = editableCell(cell)
    select(pos)
    setMobile(phone)
    setEdit({ ...pos, base: table, initial: source, expected: source, field, text: field.value, caret, mobile: phone })
  }
  function pick(pos: CellPosition, event: MouseEvent<HTMLTableCellElement>) {
    const target = event.target
    if (target instanceof HTMLTextAreaElement && event.type !== 'contextmenu') return
    const href = target instanceof Element ? target.closest<HTMLElement>('[data-href]')?.dataset.href : null
    if (href && (event.ctrlKey || event.metaKey)) {
      window.open(href, '_blank', 'noopener,noreferrer')
      return
    }
    const phone = narrow() || window.matchMedia('(pointer: coarse)').matches
    const context = event.type === 'contextmenu'
    const el = grid.current
    if (!el) return
    if (!phone && widths.length !== columns) {
      setWidths([...el.rows[0].cells].map((cell) => cell.getBoundingClientRect().width))
    }
    if (context || (phone && !same(current, pos))) {
      select(pos)
      setMobile(phone)
      setEdit(null)
      if (context) {
        event.preventDefault()
        const rect = editor.host.getBoundingClientRect()
        setPoint({ x: event.clientX - rect.left, y: event.clientY - rect.top })
      }
    } else begin(pos, phone, phone ? undefined : caretAt(event, event.currentTarget))
  }
  function cancel() {
    if (active) editor.replace(active.initial)
    setEdit(null)
    select(null)
    setWidths([])
  }
  useBlockEscape(!!active, input, cancel)
  function change(action: TableAction, pos = at) {
    const next = changeTable(table, pos, action)
    if (!next) {
      setNotice('无法继续扩展表格，请使用源码模式')
      return
    }
    setEdit(null)
    setWidths([])
    select({ row: next.row, col: next.col })
    setMobile(narrow())
    editor.replace(next.source)
    requestAnimationFrame(() =>
      grid.current?.rows[next.row]?.cells[next.col]?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    )
  }
  function history(forward: boolean) {
    setEdit(null)
    setWidths([])
    select(null)
    editor.history(forward)
  }
  function write(session: Edit, text: string) {
    const base = session.base ?? table
    const next = editCell(base, session, session.field.format(text))
    setEdit({ ...session, base, expected: next, text })
    editor.replace(next, true)
  }
  function key(event: KeyboardEvent<HTMLTextAreaElement>, session: Edit) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    const mod = event.ctrlKey || event.metaKey
    const k = event.key.toLowerCase()
    if (mod && (k === 'z' || k === 'y')) {
      event.preventDefault()
      history(k === 'y' || event.shiftKey)
      return
    }
    if (mod && ['b', 'i', 'e'].includes(k)) {
      event.preventDefault()
      const field = event.currentTarget
      const marker = k === 'b' ? '**' : k === 'i' ? '*' : '`'
      field.setRangeText(
        marker + (field.value.slice(field.selectionStart, field.selectionEnd) || '文字') + marker,
        field.selectionStart,
        field.selectionEnd,
        'end',
      )
      write(session, field.value)
      return
    }
    if ((k !== 'tab' && k !== 'enter') || (k === 'enter' && event.shiftKey)) return
    event.preventDefault()
    const next = at.row * columns + at.col + (k === 'enter' ? columns : event.shiftKey ? -1 : 1)
    if (next < 0) {
      setEdit(null)
      select(null)
      return
    }
    if (next >= rows.length * columns) {
      const added = changeTable(table, { row: rows.length - 1, col: 0 }, 'below')
      if (!added) {
        setNotice('表格过大')
        return
      }
      const field = editableCell()
      const pos = { row: added.row, col: next % columns }
      setEdit({ ...pos, initial: source, expected: added.source, field, text: '', caret: 0, mobile })
      select(pos)
      editor.replace(added.source)
    } else begin({ row: Math.floor(next / columns), col: next % columns }, mobile)
  }

  const field = active && (
    <textarea
      ref={input}
      rows={1}
      className="memo-cell-input"
      data-format={active.field.kind}
      value={active.text}
      aria-label={label || '单元格内容'}
      spellCheck={false}
      onChange={(e) => write(active, e.target.value)}
      onKeyDown={(e) => key(e, active)}
      onPaste={(event) => {
        const text = event.clipboardData.getData('text/plain')
        if (!text.includes('\t')) return
        event.preventDefault()
        const next = pasteGrid(table, at, text)
        if (!next) {
          setNotice('粘贴内容过大')
          return
        }
        setEdit(null)
        setWidths([])
        editor.replace(next)
      }}
    />
  )
  const fixed = widths.length === columns && !mobile
  const size = widths.reduce((sum, n) => sum + n, 0)
  const switchColumn = (delta: number) => {
    const el = grid.current
    const cell = el?.rows[0].cells[page + delta]
    if (el?.parentElement && cell) el.parentElement.scrollLeft = cell.offsetLeft - el.rows[0].cells[0].offsetWidth
  }
  return (
    <>
      <TableActions
        editor={{ ...editor, history }}
        table={table}
        at={at}
        change={change}
        point={point}
        onClose={() => setPoint(null)}
        notice={setNotice}
      />
      {notice && (
        <div className="memo-grid-notice" role="status">
          {notice}
        </div>
      )}
      <div
        className="memo-cm-table"
        onScroll={(e) => {
          const el = grid.current
          if (!el || !narrow() || columns < 3) return
          const step = el.rows[0].cells[1].offsetWidth
          setPage(Math.min(columns - 1, 1 + Math.round(e.currentTarget.scrollLeft / Math.max(step, 1))))
        }}
      >
        <table aria-label="Markdown 表格" ref={grid} style={fixed ? { tableLayout: 'fixed', width: size } : undefined}>
          {fixed && (
            <colgroup>
              {indices.map((i) => (
                <col key={i} style={{ width: widths[i] }} />
              ))}
            </colgroup>
          )}
          <thead>{renderRow(0)}</thead>
          <tbody>{rows.slice(1).map((_, i) => renderRow(i + 1))}</tbody>
        </table>
      </div>
      {columns > 2 && (
        <div className="memo-grid-pages">
          <button type="button" aria-label="上一列" disabled={page <= 1} onClick={() => switchColumn(-1)}>
            <ChevronLeft />
          </button>
          <span>
            {page} / {columns - 1}
          </span>
          <button type="button" aria-label="下一列" disabled={page >= columns - 1} onClick={() => switchColumn(1)}>
            <ChevronRight />
          </button>
        </div>
      )}
      {mobile &&
        current &&
        portal &&
        createPortal(
          <div className="memo-cell-sheet">
            <div>
              <strong>{label || '单元格'}</strong>
              {active ? (
                <>
                  <button type="button" onClick={cancel}>
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEdit(null)
                      select(null)
                    }}
                  >
                    完成
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => begin(current, true)}>
                  <Pencil size={15} /> 编辑
                </button>
              )}
            </div>
            {field}
          </div>,
          portal,
        )}
    </>
  )
  function renderRow(r: number) {
    const Cell = r === 0 ? 'th' : 'td'
    return (
      <tr key={r}>
        {indices.map((c) => {
          const cell = rows[r][c]
          const pos = { row: r, col: c }
          const editing = same(active, pos) && !mobile
          return (
            <Cell
              key={c}
              style={{ textAlign: alignment(table.markers[c]) }}
              tabIndex={same(current ?? { row: 0, col: 0 }, pos) ? 0 : -1}
              className={same(current, pos) ? 'is-current' : r === 0 && current?.col === c ? 'is-axis' : ''}
              onClick={(e) => pick(pos, e)}
              onContextMenu={(e) => pick(pos, e)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return
                if (e.key === 'Enter' || e.key === 'F2') {
                  e.preventDefault()
                  begin(pos, narrow())
                }
              }}
            >
              {editing ? field : <TableCellText node={cell?.node} raw={cell?.raw ?? ''} doc={table.doc} />}
            </Cell>
          )
        })}
      </tr>
    )
  }
}
