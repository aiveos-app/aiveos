import { useState } from 'react'
import { Columns2, Ellipsis, FileCode2, Rows2, Table2, Undo2, Redo2 } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { copyText } from '../../lib/clipboard'
import type { CellPosition, MemoTable, TableAction } from './memoTable'
import type { BlockEditor } from './blockEditor'

export interface MenuPoint {
  x: number
  y: number
}
export function TableActions({
  table,
  editor,
  at,
  change,
  point,
  onClose,
  notice,
}: {
  table: MemoTable
  editor: BlockEditor
  at: CellPosition
  change: (action: TableAction) => void
  point: MenuPoint | null
  onClose: () => void
  notice: (text: string) => void
}) {
  const [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  const { row, col } = at
  const { rows, columns } = table
  const close = () => {
    onClose()
    setMenu(false)
  }
  const item = (label: string, action: TableAction, disabled = false) => (
    <DropdownMenuItem
      disabled={disabled}
      variant={action.startsWith('delete') ? 'destructive' : 'default'}
      onSelect={() => change(action)}
    >
      {label}
    </DropdownMenuItem>
  )
  const copy = (name: string, text: string) => (
    <DropdownMenuItem
      onSelect={(event) => {
        void copyText(text, event.currentTarget as HTMLElement).then((ok) => notice(ok ? '已复制' : '复制失败'))
      }}
    >
      {name}
    </DropdownMenuItem>
  )
  return (
    <div className="memo-grid-bar">
      <span className="memo-grid-size">
        <Table2 />
        {rows.length - 1} × {columns}
      </span>
      <div className="memo-grid-tools">
        <button type="button" title="撤销" aria-label="撤销" onClick={() => editor.history(false)}>
          <Undo2 />
        </button>
        <button type="button" title="重做" aria-label="重做" onClick={() => editor.history(true)}>
          <Redo2 />
        </button>
        <button type="button" title="在下方插入行" aria-label="在下方插入行" onClick={() => change('below')}>
          <Rows2 />+ 行
        </button>
        <button type="button" title="在右侧插入列" aria-label="在右侧插入列" onClick={() => change('after')}>
          <Columns2 />+ 列
        </button>
        <button type="button" title="编辑表格源码" aria-label="编辑表格源码" onClick={editor.source}>
          <FileCode2 />
        </button>
        <DropdownMenu modal={false} open={menu || !!point} onOpenChange={(value) => (value ? setMenu(true) : close())}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              title="表格操作"
              aria-label="表格操作"
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => setMenu(!menu)}
              style={
                point
                  ? { position: 'absolute', left: point.x, top: point.y, width: 1, height: 1, padding: 0, opacity: 0 }
                  : undefined
              }
            >
              <Ellipsis />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align={point ? 'start' : 'end'}
            className="z-[80] min-w-40 overflow-y-auto"
            style={{ maxHeight: 'min(70dvh,32rem,var(--radix-dropdown-menu-content-available-height))' }}
            onCloseAutoFocus={(e) => e.preventDefault()}
          >
            {item('在上方插入行', 'above', row === 0)}
            {item('在下方插入行', 'below')}
            {item('在左侧插入列', 'before')}
            {item('在右侧插入列', 'after')}
            <DropdownMenuSeparator />
            {item('向上移动行', 'up', row < 2)}
            {item('向下移动行', 'down', row === 0 || row === rows.length - 1)}
            {item('向左移动列', 'moveLeft', col === 0)}
            {item('向右移动列', 'moveRight', col === columns - 1)}
            <DropdownMenuSeparator />
            {item('左对齐', 'left')}
            {item('居中对齐', 'center')}
            {item('右对齐', 'right')}
            <DropdownMenuSeparator />
            {item('复制并插入行', 'duplicateRow')}
            {item('复制并插入列', 'duplicateColumn')}
            {copy('复制行', rows[row]?.map((cell) => cell.raw).join('\t') ?? '')}
            {copy('复制列', rows.map((cells) => cells[col]?.raw ?? '').join('\n'))}
            {copy('复制整个表格', table.source)}
            <DropdownMenuItem onSelect={editor.source}>编辑表格源码</DropdownMenuItem>
            <DropdownMenuSeparator />
            {item('删除行', 'deleteRow', row === 0)}
            {item('删除列', 'deleteColumn', columns === 1)}
            <DropdownMenuItem variant="destructive" onSelect={() => setConfirm(table.source)}>
              删除表格
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null)
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>删除整个表格？</AlertDialogTitle>
            <AlertDialogDescription>
              将移除表头和全部 {rows.length - 1} 行数据。可以在编辑器中撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction disabled={confirm !== table.source} onClick={() => editor.replace('')}>
              删除表格
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
