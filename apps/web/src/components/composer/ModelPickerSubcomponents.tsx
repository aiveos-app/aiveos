import { cn } from 'cn'
import { Brain, Check, Grid2X2, LoaderCircle, RefreshCw, Star } from 'lucide-react'
import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from 'react'
import ProviderIcon from '../ProviderIcon'
import { Button } from '../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { type ComposerModelGroup, EFFORT_LABELS, effortDisplayName, type ModelChoice, usable } from './modelPickerUtils'

const AUTO_EFFORT_VALUE = '__auto__'

export function DesktopEffortSelect({
  efforts,
  activeEffort,
  visible,
  open,
  disabled,
  onOpenChange,
  onChange,
}: {
  efforts: string[]
  activeEffort: string
  visible: boolean
  open: boolean
  disabled?: boolean
  onOpenChange: (open: boolean) => void
  onChange: (effort: string) => void
}) {
  const label = effortDisplayName(activeEffort)
  return (
    <div className="hidden shrink-0 @[420px]:flex">
      <Select
        open={visible && open}
        onOpenChange={onOpenChange}
        value={activeEffort || AUTO_EFFORT_VALUE}
        onValueChange={(value) => onChange(value === AUTO_EFFORT_VALUE ? '' : value)}
        disabled={disabled}
      >
        <SelectTrigger
          aria-label={`思考强度 · ${label}`}
          title={`思考强度：${label}`}
          className={cn(
            'h-7 w-fit gap-1 rounded-md border-0 bg-transparent px-1.5 text-xs font-medium shadow-none data-[size=default]:h-7 dark:bg-transparent dark:hover:bg-secondary [&>svg:last-child]:size-3',
            activeEffort ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          <Brain aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <SelectValue>{label}</SelectValue>
        </SelectTrigger>
        <SelectContent position="popper" side="top" align="start">
          <SelectItem value={AUTO_EFFORT_VALUE}>{effortDisplayName('')}</SelectItem>
          {efforts.map((option) => (
            <SelectItem key={option} value={option}>
              {effortDisplayName(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function PersistentEffort({ selected, select }: { selected: boolean; select: () => void }) {
  const timer = useRef<number | undefined>(undefined)
  const held = useRef(false)
  const [hint, setHint] = useState(false)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  function release() {
    window.clearTimeout(timer.current)
    setHint(false)
  }
  return (
    <button
      type="button"
      aria-label={EFFORT_LABELS.persistent}
      aria-pressed={selected}
      className="group relative min-h-10 flex-1 select-none rounded-md px-1 text-xl leading-none text-muted-foreground hover:bg-background/60 aria-pressed:bg-success/15 aria-pressed:text-success min-[601px]:min-h-8"
      onPointerDown={(event) => {
        held.current = false
        if (event.pointerType !== 'touch') return
        timer.current = window.setTimeout(() => {
          held.current = true
          setHint(true)
        }, 450)
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        if (!held.current || event.detail === 0) select()
      }}
    >
      ∞
      <span
        role="tooltip"
        className={cn(
          'pointer-events-none absolute right-0 bottom-full z-10 mb-1 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-xs text-background shadow-sm',
          !hint && 'invisible group-hover:visible group-focus-visible:visible',
        )}
      >
        {EFFORT_LABELS.persistent}
      </span>
    </button>
  )
}

export function EffortOptions({
  options,
  value,
  focusSelection,
  onChange,
}: {
  options: string[]
  value: string
  focusSelection: boolean
  onChange: (value: string) => void
}) {
  const group = useRef<HTMLFieldSetElement>(null)
  useEffect(() => {
    if (focusSelection)
      group.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({ preventScroll: true })
  }, [focusSelection])

  function moveFocus(event: KeyboardEvent<HTMLFieldSetElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    if (!(event.target instanceof HTMLButtonElement)) return
    const buttons = [...event.currentTarget.querySelectorAll('button')]
    const index = buttons.indexOf(event.target)
    if (index < 0) return
    event.preventDefault()
    const offset = event.key === 'ArrowLeft' ? -1 : 1
    buttons[(index + offset + buttons.length) % buttons.length].focus()
  }

  return (
    <fieldset
      ref={group}
      aria-label="思考强度"
      onKeyDown={moveFocus}
      className="flex min-w-0 flex-1 flex-wrap gap-0.5 rounded-lg bg-muted/70 p-0.5 [&>button:focus-visible]:outline-2 [&>button:focus-visible]:outline-ring"
    >
      {['', ...options].map((option) =>
        option === 'persistent' ? (
          <PersistentEffort key={option} selected={value === option} select={() => onChange(option)} />
        ) : (
          <button
            key={option}
            type="button"
            aria-pressed={value === option}
            onClick={() => onChange(option)}
            className="min-h-10 flex-1 whitespace-nowrap rounded-md px-0.5 text-xs text-muted-foreground hover:bg-background/60 aria-pressed:bg-success/15 aria-pressed:font-medium aria-pressed:text-success min-[601px]:min-h-8 min-[601px]:px-1.5"
          >
            {effortDisplayName(option)}
          </button>
        ),
      )}
    </fieldset>
  )
}

export function CatalogueStatus({
  group,
  showAgent,
  onRetry,
}: {
  group: ComposerModelGroup
  showAgent: boolean
  onRetry?: () => void
}) {
  const message = showAgent ? `${group.displayName} · ` : ''
  if (!usable(group)) {
    return (
      <p className="break-words px-2.5 py-2 text-xs text-muted-foreground">
        {message}
        {group.detail || (group.available ? '尚未登录' : '当前执行机不可用')}
      </p>
    )
  }
  if (group.status === 'loading') {
    return (
      <div role="status" className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted-foreground">
        <LoaderCircle aria-hidden="true" className="size-3.5 shrink-0 motion-safe:animate-spin" />
        {message}正在加载模型
      </div>
    )
  }
  if (group.status === 'unavailable') {
    return (
      <div className="px-2.5 py-2 text-xs text-muted-foreground">
        <p role="status" className="break-words">
          {message}
          {group.error ?? '模型列表暂不可用'}
        </p>
        {onRetry && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2 mt-1.5 min-h-10 justify-start gap-2 px-2 min-[601px]:min-h-8"
            aria-label={`重新获取 ${group.displayName} 模型`}
            onClick={onRetry}
          >
            <RefreshCw aria-hidden="true" className="size-3.5" />
            重新获取模型
          </Button>
        )}
      </div>
    )
  }
  return null
}

export function ModelChoiceRow({
  choice,
  selected,
  active,
  starred,
  hasAgentFilters,
  highlightedRef,
  onChoose,
  onFavorite,
}: {
  choice: ModelChoice
  selected: boolean
  active: boolean
  starred: boolean
  hasAgentFilters: boolean
  highlightedRef?: RefObject<HTMLDivElement | null>
  onChoose: () => void
  onFavorite: () => void
}) {
  const name = `${choice.agent.displayName} · ${choice.name}`
  return (
    <div
      ref={active ? highlightedRef : undefined}
      className={cn(
        'group/choice flex min-w-0 items-center rounded-lg pr-1.5',
        selected ? 'bg-success/10 text-success' : 'hover:bg-accent',
        active && 'outline -outline-offset-1 outline-ring',
      )}
    >
      <button
        type="button"
        aria-label={name}
        aria-pressed={selected}
        title={name}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 text-left text-[13px] min-[601px]:min-h-9"
        onClick={onChoose}
      >
        <ProviderIcon provider={choice.agent.id} />
        <span className="min-w-0 flex-1 truncate">{choice.name}</span>
        {hasAgentFilters && (
          <span className="max-w-24 shrink-0 truncate text-[11px] text-muted-foreground">
            {choice.agent.displayName}
          </span>
        )}
      </button>
      <button
        type="button"
        aria-label={`${starred ? '取消收藏' : '收藏'} ${name}`}
        aria-pressed={starred}
        title={starred ? '取消收藏' : '收藏'}
        className={cn(
          'grid h-11 w-8 shrink-0 place-items-center rounded-md hover:bg-background/50 focus-visible:opacity-100 min-[601px]:size-8',
          starred
            ? 'text-warning'
            : 'text-muted-foreground [@media(pointer:fine)]:opacity-0 group-hover/choice:opacity-100 group-focus-within/choice:opacity-100',
        )}
        onClick={onFavorite}
      >
        <Star aria-hidden="true" className={cn('size-4', starred && 'fill-current')} />
      </button>
      <span aria-hidden="true" className="grid w-5 shrink-0 place-items-center">
        {selected && <Check className="size-4" />}
      </span>
    </div>
  )
}

export function ModelPickerAgentNav({
  filterId,
  showAgents,
  filters,
  activeFilterId,
  onSelect,
}: {
  filterId: string
  showAgents: boolean
  filters: { id: string | null; name: string; count: number }[]
  activeFilterId: string | null
  onSelect: (id: string | null) => void
}) {
  return (
    <nav
      id={filterId}
      aria-label="按 Agent 筛选"
      className={cn(
        'scroll-y min-h-0 w-full gap-1 overflow-auto p-1.5 min-[601px]:block min-[601px]:w-[10.25rem] min-[601px]:shrink-0 min-[601px]:border-r min-[601px]:border-border min-[601px]:bg-background/45',
        showAgents ? 'grid auto-rows-min grid-cols-2' : 'hidden',
      )}
    >
      {filters.map(({ id, name, count }) => (
        <button
          key={id ?? 'all'}
          type="button"
          aria-pressed={id === activeFilterId}
          onClick={() => onSelect(id)}
          className={cn(
            'flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-muted-foreground hover:bg-accent aria-pressed:bg-success/10 aria-pressed:font-medium aria-pressed:text-success min-[601px]:min-h-9',
            id === null && 'col-span-2 min-[601px]:mb-1',
          )}
        >
          {id ? <ProviderIcon provider={id} /> : <Grid2X2 aria-hidden="true" className="size-4 shrink-0" />}
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <span className="text-[11px] tabular-nums text-muted-foreground">{count}</span>
        </button>
      ))}
    </nav>
  )
}

export function ModelPickerEffortBar({
  selectedKey,
  label,
  efforts,
  activeEffort,
  choosingEffort,
  inspectionModel,
  finishedInspection,
  onChooseEffort,
  onRetryInspection,
}: {
  selectedKey: string
  label: string
  efforts: string[]
  activeEffort: string
  choosingEffort: boolean
  inspectionModel?: string
  finishedInspection?: string
  onChooseEffort: (value: string) => void
  onRetryInspection: () => void
}) {
  return (
    <div
      className={cn(
        'shrink-0 border-t border-border p-2.5 min-[601px]:px-3.5',
        choosingEffort ? 'space-y-2' : 'flex items-center gap-2 min-[601px]:gap-3.5',
      )}
    >
      {choosingEffort ? (
        <div className="flex items-center gap-2 text-xs">
          <span className="shrink-0 font-medium">选择思考强度</span>
          <span className="ml-auto min-w-0 truncate text-muted-foreground">{label}</span>
        </div>
      ) : (
        <span className="shrink-0 text-xs">思考强度</span>
      )}
      {efforts.length ? (
        <EffortOptions
          key={selectedKey}
          options={efforts}
          value={activeEffort}
          focusSelection={choosingEffort}
          onChange={onChooseEffort}
        />
      ) : (
        <div role="status" className="flex min-h-10 items-center gap-2 text-xs text-muted-foreground">
          {finishedInspection !== inspectionModel ? (
            <>
              <LoaderCircle className="size-4 motion-safe:animate-spin" />
              正在读取思考强度…
            </>
          ) : (
            <>
              暂时无法读取思考强度
              <button
                type="button"
                className="min-h-10 shrink-0 px-1 text-foreground underline underline-offset-2"
                onClick={onRetryInspection}
              >
                重试
              </button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="ml-auto shrink-0"
                onClick={() => onChooseEffort('')}
              >
                使用自动
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
