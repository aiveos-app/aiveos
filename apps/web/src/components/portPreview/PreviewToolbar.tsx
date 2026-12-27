import type { ReactNode, RefObject } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Ellipsis,
  ExternalLink,
  Globe,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  MonitorSmartphone,
  RefreshCw,
  Star,
  X,
} from 'lucide-react'
import { RecordingMenuItem } from '../WorkbenchRecording'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { buttonClass, type PreviewPage, type PreviewServiceEntry, type PreviewSize, toolClass } from './shared'

export function PreviewHeader({
  hiddenTools,
  mobile,
  picker,
  editing,
  full,
  active,
  busy,
  error,
  name,
  input,
  current,
  index,
  historyLength,
  page,
  service,
  size,
  cwd,
  threadId,
  frame,
  form,
  onClose,
  onTogglePicker,
  onExitHidden,
  onStartEditing,
  onCancelEditing,
  onJump,
  onReload,
  onToggleFull,
  onOpenFeedback,
  onChangeSize,
  onTogglePin,
}: {
  hiddenTools: boolean
  mobile?: boolean
  picker: boolean
  editing: boolean
  full: boolean
  active: boolean
  busy: boolean
  error: string
  name: string
  input: string
  current: string
  index: number
  historyLength: number
  page?: PreviewPage
  service?: PreviewServiceEntry
  size: PreviewSize
  cwd?: string
  threadId?: string
  frame: RefObject<HTMLIFrameElement | null>
  form: ReactNode
  onClose?: () => void
  onTogglePicker: () => void
  onExitHidden: () => void
  onStartEditing: () => void
  onCancelEditing: () => void
  onJump: (next: number) => void
  onReload: () => void
  onToggleFull: () => void
  onOpenFeedback: () => void
  onChangeSize: (value: PreviewSize) => void
  onTogglePin: () => void
}) {
  if (hiddenTools) {
    return (
      <button
        type="button"
        aria-label={full ? '退出全屏' : '显示预览工具栏'}
        onClick={onExitHidden}
        className="absolute right-2 top-[max(0.5rem,env(safe-area-inset-top))] z-20 grid size-11 place-items-center rounded-full border border-border bg-card/90 shadow"
      >
        {full ? <Minimize2 className="size-4" /> : <ChevronDown className="size-4" />}
      </button>
    )
  }

  const itemClass = 'min-h-11 md:min-h-9'
  const tools = (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger className={toolClass} aria-label="预览选项" title="预览选项">
        <Ellipsis className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48 data-[state=closed]:animate-none!">
        <DropdownMenuItem className={itemClass} onSelect={onTogglePicker}>
          <Globe aria-hidden="true" />
          切换开发服务
        </DropdownMenuItem>
        {mobile && (
          <>
            <DropdownMenuItem
              className={itemClass}
              disabled={!index || busy || !page}
              onSelect={() => onJump(index - 1)}
            >
              <ArrowLeft />
              后退
            </DropdownMenuItem>
            <DropdownMenuItem
              className={itemClass}
              disabled={index === historyLength - 1 || busy || !page}
              onSelect={() => onJump(index + 1)}
            >
              <ArrowRight />
              前进
            </DropdownMenuItem>
          </>
        )}
        {page && (
          <DropdownMenuItem asChild className={itemClass}>
            <a href={page.mount + current} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden="true" /> 在新标签页打开
            </a>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className={itemClass} onSelect={onToggleFull}>
          {full ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
          {full ? '退出全屏' : '全屏预览'}
        </DropdownMenuItem>
        {(cwd || threadId) && (
          <DropdownMenuItem className={itemClass} disabled={busy} onSelect={onOpenFeedback}>
            <MessageSquarePlus aria-hidden="true" /> 反馈给 Agent
          </DropdownMenuItem>
        )}
        {!mobile && page && !busy && !error && (
          <RecordingMenuItem
            className={itemClass}
            label="录制预览"
            name={service?.name || `端口 ${page.port} 预览`}
            getTarget={() => frame.current}
          />
        )}
        <DropdownMenuSeparator />
        {([0, 390, 768, 'compare'] as const).map((value) =>
          value === 'compare' && mobile ? null : (
            <DropdownMenuItem key={value} className={itemClass} onSelect={() => onChangeSize(value)}>
              {size === value ? <Check /> : <MonitorSmartphone />}
              {value === 'compare'
                ? '并排对比 390 / 768'
                : value === 390
                  ? '手机 390 px'
                  : value === 768
                    ? '平板 768 px'
                    : '自适应宽度'}
            </DropdownMenuItem>
          ),
        )}
        {page && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className={itemClass} onSelect={onTogglePin}>
              <Star />
              {service?.pinned ? '取消固定' : '固定当前服务'}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  return (
    <div
      className={
        'flex min-w-0 shrink-0 items-center gap-0.5 border-border bg-card px-1 py-0.5 ' +
        (mobile && !picker ? 'order-last border-t [&>button]:min-h-11 [&>button]:min-w-11' : 'border-b')
      }
    >
      {picker ? (
        <>
          <span className="flex min-w-0 flex-1 items-center gap-2 px-2 text-sm">
            <Globe className="size-4 shrink-0" />
            <span className="truncate">{name}</span>
          </span>
          {active && (
            <button type="button" className={buttonClass} onClick={onTogglePicker}>
              返回预览
            </button>
          )}
          {onClose && (
            <button type="button" className={toolClass} aria-label="关闭应用预览" onClick={onClose}>
              <X className="size-5" />
            </button>
          )}
        </>
      ) : editing ? (
        <>
          <div className="min-w-0 flex-1">{form}</div>
          <button type="button" className={toolClass} aria-label="取消编辑地址" onClick={onCancelEditing}>
            <X className="size-4" />
          </button>
        </>
      ) : (
        <>
          {mobile ? (
            <button
              type="button"
              className={toolClass}
              aria-label={onClose ? '关闭应用预览' : '返回服务列表'}
              onClick={onClose ?? onTogglePicker}
            >
              {onClose ? <X className="size-5" /> : <ArrowLeft className="size-5" />}
            </button>
          ) : (
            <>
              <button
                type="button"
                className={toolClass}
                title="后退"
                disabled={!index || busy || !page}
                onClick={() => onJump(index - 1)}
              >
                <ArrowLeft className="size-4" />
              </button>
              <button
                type="button"
                className={toolClass}
                title="前进"
                disabled={index === historyLength - 1 || busy || !page}
                onClick={() => onJump(index + 1)}
              >
                <ArrowRight className="size-4" />
              </button>
            </>
          )}
          <button
            type="button"
            aria-label="编辑开发服务地址"
            title={name + ' · ' + input.split(/[?#]/)[0]}
            className="mx-0.5 flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg bg-secondary/70 px-2 text-left text-xs md:min-h-8"
            onClick={onStartEditing}
          >
            <span className="min-w-0 flex-1 truncate font-mono">
              {service?.name ? service.name + ' · ' : ''}
              {input.split(/[?#]/)[0]}
            </span>
          </button>
          <button type="button" className={toolClass} title="重新加载" disabled={busy} onClick={onReload}>
            <RefreshCw className="size-4" />
          </button>
          {tools}
        </>
      )}
    </div>
  )
}
