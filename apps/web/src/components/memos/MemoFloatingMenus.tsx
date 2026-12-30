import {
  Bold,
  CheckSquare,
  Code,
  GitBranch,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  Minus,
  Quote,
  Strikethrough,
  Table,
} from 'lucide-react'

export interface SlashCommandItem {
  id: string
  label: string
  hint: string
  keywords: string[]
  icon: typeof Heading1
  insert: string
  cursorOffset?: number
}

export const SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: 'h1',
    label: '一级标题',
    hint: '# 标题',
    keywords: ['h1', 'heading', 'title', '标题', '一级'],
    icon: Heading1,
    insert: '# ',
  },
  {
    id: 'h2',
    label: '二级标题',
    hint: '## 标题',
    keywords: ['h2', 'heading', '标题', '二级'],
    icon: Heading2,
    insert: '## ',
  },
  {
    id: 'h3',
    label: '三级标题',
    hint: '### 标题',
    keywords: ['h3', 'heading', '标题', '三级'],
    icon: Heading3,
    insert: '### ',
  },
  {
    id: 'todo',
    label: '待办清单',
    hint: '- [ ] 任务',
    keywords: ['todo', 'task', 'checkbox', '待办', '清单', '任务'],
    icon: CheckSquare,
    insert: '- [ ] ',
  },
  {
    id: 'list',
    label: '无序列表',
    hint: '- 列表项',
    keywords: ['list', 'ul', 'bullet', '列表'],
    icon: List,
    insert: '- ',
  },
  {
    id: 'quote',
    label: '引用块',
    hint: '> 引用',
    keywords: ['quote', 'blockquote', '引用'],
    icon: Quote,
    insert: '> ',
  },
  {
    id: 'code',
    label: '代码块',
    hint: '```ts',
    keywords: ['code', 'fence', 'snippet', '代码', '代码块'],
    icon: Code,
    insert: '```ts\n\n```',
    cursorOffset: 6,
  },
  {
    id: 'mermaid',
    label: 'Mermaid 流程图',
    hint: '```mermaid',
    keywords: ['mermaid', 'diagram', 'chart', '流程图', '图表'],
    icon: GitBranch,
    insert: '```mermaid\nflowchart LR\n  A[开始] --> B[完成]\n```',
    cursorOffset: 24,
  },
  {
    id: 'table',
    label: 'Markdown 表格',
    hint: '| 列 1 | 列 2 |',
    keywords: ['table', 'grid', '表格'],
    icon: Table,
    insert: '| 列 1 | 列 2 |\n| --- | --- |\n|  |  |',
    cursorOffset: 2,
  },
  {
    id: 'hr',
    label: '分割线',
    hint: '---',
    keywords: ['hr', 'divider', 'line', '分割线'],
    icon: Minus,
    insert: '---\n',
  },
]

export function filterSlashCommands(query: string): SlashCommandItem[] {
  const needle = query.trim().toLocaleLowerCase('en-US')
  if (!needle) return SLASH_COMMANDS
  return SLASH_COMMANDS.filter(
    (item) =>
      item.label.toLocaleLowerCase('en-US').includes(needle) ||
      item.id.includes(needle) ||
      item.keywords.some((kw) => kw.includes(needle)),
  )
}

export interface HeadingOutlineItem {
  block?: 'table' | 'diagram'
  line: number
  level: number
  text: string
}

export function extractMarkdownOutline(content: string): HeadingOutlineItem[] {
  const out: HeadingOutlineItem[] = []
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fence) {
      const marker = fence[1]
      if (!inFence) {
        inFence = true
        fenceChar = marker[0]
        fenceLen = marker.length
        if (/^mermaid\b/i.test(line.slice(fence[0].length).trim()))
          out.push({ line: i + 1, level: 0, text: 'Mermaid 流程图', block: 'diagram' })
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false
      }
      continue
    }
    if (inFence) continue
    if (line.includes('|') && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      out.push({
        line: i + 1,
        level: 0,
        block: 'table',
        text:
          line
            .replace(/^\s*\||\|\s*$/g, '')
            .split('|')
            .map((v) => v.trim())
            .join(' · ') || '表格',
      })
    }
    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (heading) {
      out.push({
        line: i + 1,
        level: heading[1].length,
        text: heading[2].replace(/\s+#+\s*$/, '').replace(/[*_`~]/g, ''),
      })
    } else if (line.trim() && /^ {0,3}(?:=+|-+)\s*$/.test(lines[i + 1] ?? '')) {
      out.push({ line: i + 1, level: lines[i + 1].trim().startsWith('=') ? 1 : 2, text: line.trim() })
    }
  }
  return out
}

export function SlashCommandPopup({
  coords,
  items,
  selectedIndex,
  onHover,
  onSelect,
}: {
  coords: { left: number; top: number }
  items: SlashCommandItem[]
  selectedIndex: number
  onHover: (index: number) => void
  onSelect: (item: SlashCommandItem) => void
}) {
  if (items.length === 0) return null
  return (
    <div
      role="listbox"
      aria-label="斜杠块命令"
      style={{ left: coords.left, top: coords.top }}
      className="fixed z-50 w-60 overflow-hidden rounded-xl border border-border bg-popover/95 p-1 text-popover-foreground shadow-2xl backdrop-blur-md"
    >
      <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">插入块 · ↑↓ 选择 · Enter 确认</div>
      <div className="max-h-64 overflow-y-auto">
        {items.map((item, idx) => {
          const Icon = item.icon
          const active = idx === selectedIndex
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={active}
              onMouseEnter={() => onHover(idx)}
              onMouseDown={(e) => {
                e.preventDefault()
                onSelect(item)
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs leading-none transition-colors ${
                active ? 'bg-secondary text-foreground' : 'text-foreground/85 hover:bg-secondary/60'
              }`}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/70 bg-background/70 text-muted-foreground">
                <Icon className="size-3.5" strokeWidth={1.7} />
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{item.hint}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function SelectionBubbleBar({
  coords,
  onBold,
  onItalic,
  onStrike,
  onInlineCode,
  onLink,
}: {
  coords: { left: number; top: number }
  onBold: () => void
  onItalic: () => void
  onStrike: () => void
  onInlineCode: () => void
  onLink: () => void
}) {
  const btn =
    'inline-flex h-6 items-center justify-center rounded-md px-1.5 text-[11px] leading-none text-foreground/90 transition-colors hover:bg-raised hover:text-foreground'
  return (
    <div
      role="toolbar"
      aria-label="选中文本格式"
      style={{ left: coords.left, top: coords.top }}
      onMouseDown={(e) => e.preventDefault()}
      className="fixed z-50 flex -translate-x-1/2 -translate-y-full items-center gap-0.5 rounded-lg border border-input bg-popover/95 px-1 py-1 shadow-xl backdrop-blur-md"
    >
      <button type="button" title="粗体 (⌘/Ctrl+B)" aria-label="粗体" onClick={onBold} className={btn}>
        <Bold className="size-3.5" strokeWidth={2} />
      </button>
      <button type="button" title="斜体 (⌘/Ctrl+I)" aria-label="斜体" onClick={onItalic} className={btn}>
        <Italic className="size-3.5" strokeWidth={1.9} />
      </button>
      <button type="button" title="删除线" aria-label="删除线" onClick={onStrike} className={btn}>
        <Strikethrough className="size-3.5" strokeWidth={1.9} />
      </button>
      <button type="button" title="行内代码 (⌘/Ctrl+E)" aria-label="行内代码" onClick={onInlineCode} className={btn}>
        <Code className="size-3.5" strokeWidth={1.9} />
      </button>
      <button type="button" title="链接 (⌘/Ctrl+K)" aria-label="链接" onClick={onLink} className={btn}>
        <Link2 className="size-3.5" strokeWidth={1.9} />
      </button>
    </div>
  )
}
