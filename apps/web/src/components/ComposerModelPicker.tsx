import type { ModelInfo, ProviderStatus } from '@aiveos/protocol'
import { cn } from 'cn'
import { Check, ChevronDown, Grid2X2, LoaderCircle, RefreshCw, Search, Star } from 'lucide-react'
import { Popover } from 'radix-ui'
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import { runnerStorageKey } from '../lib/runner'
import { inspectModelEfforts, readModels } from '../lib/modelCache'
import { useRunnerId } from '../lib/runnerScope'
import AccountQuotaButton from './AccountQuotaButton'
import ProviderIcon from './ProviderIcon'
import { Button } from './ui/button'

const EFFORT_LABELS: Record<string, string> = {
  default: '默认',
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
  ultra: '超高',
  persistent: '持续推理',
}

export const effortDisplayName = (value: string) => (value ? (EFFORT_LABELS[value] ?? value) : '自动')

export type ComposerModelCatalog = {
  models: ModelInfo[]
  status?: 'loading' | 'unavailable'
  error?: string
}

export type ComposerModelGroup = Pick<ProviderStatus, 'id' | 'displayName' | 'available' | 'authenticated' | 'detail'> &
  ComposerModelCatalog

export type ModelPickerPanel = 'model' | 'quota'

interface Props {
  provider: string
  groups: ComposerModelGroup[]
  model: string
  effort: string
  visible: boolean
  desktop: boolean
  panel: ModelPickerPanel | null
  disabled?: boolean
  onPanelChange: (panel: ModelPickerPanel, open: boolean) => void
  onModelChange: (provider: string, model: string) => void
  onEffortChange: (effort: string) => void
  onRetryModels?: () => void
}

interface ModelChoice {
  key: string
  agent: ComposerModelGroup
  model: string
  name: string
}

type Preferences = { recent: string[]; favorites: string[] }

const EMPTY_PREFERENCES: Preferences = { recent: [], favorites: [] }
const MAX_RECENT_MODELS = 3
const DEFAULT_MODEL: ModelInfo = { id: '', displayName: '默认模型' }
const usable = (group: ComposerModelGroup) => group.available && group.authenticated !== false
const modelKey = (agent: string, model: string) => JSON.stringify([agent, model])
const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s._/-]/g, '')

function matches(text: string, query: string) {
  let index = 0
  for (const char of normalize(text)) {
    if (char === query[index]) index++
  }
  return index === query.length
}

function modelDisplayName(model: ModelInfo, models: ModelInfo[]) {
  const name = model.displayName || model.id
  return models.some((other) => other.id !== model.id && (other.displayName || other.id) === name)
    ? `${name} · ${model.id}`
    : name
}

function readPreferences(key: string, fallback = EMPTY_PREFERENCES): Preferences {
  try {
    const stored = globalThis.localStorage?.getItem(key)
    if (stored) {
      const parsed: Partial<Preferences> | null = JSON.parse(stored)
      return {
        recent: Array.isArray(parsed?.recent) ? parsed.recent.filter((key) => typeof key === 'string') : [],
        favorites: Array.isArray(parsed?.favorites) ? parsed.favorites.filter((key) => typeof key === 'string') : [],
      }
    }
  } catch {
    // The open picker can still keep preferences if browser storage is disabled.
  }
  return fallback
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

function EffortOptions({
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

function CatalogueStatus({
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

export default function ComposerModelPicker({
  provider,
  groups,
  model,
  effort,
  visible,
  desktop,
  panel,
  disabled,
  onPanelChange,
  onModelChange,
  onEffortChange,
  onRetryModels,
}: Props) {
  const runner = useRunnerId()
  const storageKey = runnerStorageKey('aiveos.composer.model-picker', runner)
  const [preferences, setPreferences] = useState(() => readPreferences(storageKey))
  const [recentAtOpen, setRecentAtOpen] = useState<string[]>([])
  const [effortTarget, setEffortTarget] = useState<string>()
  const [finishedInspection, setFinishedInspection] = useState<string>()
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<string | null>(null)
  const [showAgents, setShowAgents] = useState(false)
  const [highlighted, setHighlighted] = useState<string>()
  const searchRef = useRef<HTMLInputElement>(null)
  const scopeRef = useRef<HTMLButtonElement>(null)
  const resultsRef = useRef<HTMLElement>(null)
  const highlightedRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const filterId = useId()
  const hasAgentFilters = groups.length > 1
  const current = groups.find((group) => group.id === provider)
  const selected = current?.models.find((item) => item.id === model)
  const label = selected && current ? modelDisplayName(selected, current.models) : model || DEFAULT_MODEL.displayName
  const agentName = current?.displayName ?? provider
  const efforts = selected?.efforts ?? []
  const activeEffort = efforts.includes(effort) ? effort : ''
  const selectedKey = modelKey(provider, model)
  const choosingEffort = panel === 'model' && effortTarget === selectedKey
  const inspectionModel =
    provider === 'antigravity' && selected && selected.efforts === undefined ? selected.id : undefined

  useEffect(() => {
    if (!inspectionModel || !visible) {
      setFinishedInspection(undefined)
      return
    }
    if (finishedInspection === inspectionModel) return
    let cancelled = false
    void inspectModelEfforts(runner, inspectionModel)
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setFinishedInspection(inspectionModel)
      })
    return () => {
      cancelled = true
    }
  }, [inspectionModel, runner, visible, finishedInspection])

  useEffect(() => {
    // AGY may only confirm that there are no levels after selecting a model.
    if (choosingEffort && selected?.efforts?.length === 0) onPanelChange('model', false)
  }, [choosingEffort, selected?.efforts?.length, onPanelChange])

  const choices = useMemo(
    () =>
      groups.filter(usable).flatMap((agent) => {
        const options = [DEFAULT_MODEL, ...agent.models]
        if (agent.id === provider && model && !agent.models.some(({ id }) => id === model)) {
          options.push({ id: model, displayName: model })
        }
        return options.map((option) => ({
          key: modelKey(agent.id, option.id),
          agent,
          model: option.id,
          name: modelDisplayName(option, agent.models),
        }))
      }),
    [groups, provider, model],
  )

  const filter = groups.find((group) => group.id === scope)
  const search = normalize(query)
  const matching = choices.filter(
    (choice) =>
      (!filter || choice.agent.id === filter.id) &&
      (!search ||
        matches(`${choice.name} ${choice.agent.displayName}`, search) ||
        matches(`${choice.agent.displayName} ${choice.model} ${choice.name}`, search)),
  )
  const sections: { label: string; choices: ModelChoice[] }[] = []
  if (search || filter) {
    sections.push({ label: search ? '搜索结果' : (filter?.displayName ?? ''), choices: matching })
  } else {
    const remaining = new Map(matching.map((choice) => [choice.key, choice]))
    // Keep rows in place while the user is choosing an effort.
    const recent = recentAtOpen.filter((key) => remaining.has(key))
    for (const [label, keys] of [
      ['最近使用', recent],
      ['收藏', preferences.favorites],
    ] as const) {
      const rows: ModelChoice[] = []
      for (const key of keys) {
        const choice = remaining.get(key)
        if (choice) rows.push(choice)
        remaining.delete(key)
      }
      if (rows.length) sections.push({ label, choices: rows })
    }
    const otherChoices = [...remaining.values()]
    sections.push({
      label: sections.length ? '其他模型' : '全部模型',
      choices: [...otherChoices.filter(({ model }) => model), ...otherChoices.filter(({ model }) => !model)],
    })
  }

  const visibleChoices = sections.flatMap((section) => section.choices)
  const statusGroups = groups.filter((group) => {
    if (filter) return group.id === filter.id
    if (search) return matches(group.displayName, search)
    return groups.length === 1 || (usable(group) && group.status)
  })
  const filters = [
    { id: null, name: '全部 Agent', count: groups.reduce((total, group) => total + group.models.length, 0) },
    ...groups.map((group) => ({ id: group.id, name: group.displayName, count: group.models.length })),
  ]

  useEffect(() => {
    if (panel === 'model' && highlighted) highlightedRef.current?.scrollIntoView({ block: 'nearest' })
  }, [panel, highlighted])

  function updatePreferences(update: (current: Preferences) => Preferences) {
    const next = update(readPreferences(storageKey, preferences))
    setPreferences(next)
    try {
      globalThis.localStorage?.setItem(storageKey, JSON.stringify(next))
    } catch {
      // Keep the current browser view interactive when storage is unavailable.
    }
  }

  function choose(choice: ModelChoice) {
    updatePreferences((current) => ({
      ...current,
      recent: [choice.key, ...current.recent.filter((key) => key !== choice.key)].slice(0, MAX_RECENT_MODELS),
    }))
    if (choice.key !== selectedKey || !choice.model) onModelChange(choice.agent.id, choice.model)
    const target = choice.agent.models.find((item) => item.id === choice.model)
    if (target && (target.efforts?.length || (choice.agent.id === 'antigravity' && target.efforts === undefined))) {
      setHighlighted(undefined)
      setEffortTarget(choice.key)
      if (!target.efforts) {
        setFinishedInspection(undefined)
        contentRef.current?.focus({ preventScroll: true })
      }
      return
    }
    onPanelChange('model', false)
  }

  function chooseEffort(value: string) {
    onEffortChange(value)
    onPanelChange('model', false)
  }

  function favorite(choice: ModelChoice) {
    updatePreferences((current) => ({
      ...current,
      favorites: current.favorites.includes(choice.key)
        ? current.favorites.filter((key) => key !== choice.key)
        : [choice.key, ...current.favorites],
    }))
  }

  function filterBy(id: string | null) {
    setEffortTarget(undefined)
    setScope(id)
    setQuery('')
    setShowAgents(false)
    setHighlighted(undefined)
    if (resultsRef.current) resultsRef.current.scrollTop = 0
    if (window.matchMedia('(min-width: 601px)').matches) searchRef.current?.focus()
    else scopeRef.current?.focus()
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    const { key } = event
    if (hasAgentFilters && !query && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      event.preventDefault()
      const index = filters.findIndex(({ id }) => id === (filter?.id ?? null))
      const offset = key === 'ArrowRight' ? 1 : -1
      filterBy(filters[(index + offset + filters.length) % filters.length].id)
      return
    }
    if (!visibleChoices.length || (showAgents && window.matchMedia('(max-width: 600px)').matches)) return
    const index = visibleChoices.findIndex((choice) => choice.key === highlighted)
    if (key === 'Enter') {
      event.preventDefault()
      choose(visibleChoices[Math.max(0, index)])
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      event.preventDefault()
      const next = key === 'ArrowUp' ? (index < 0 ? visibleChoices.length - 1 : index - 1) : index + 1
      setHighlighted(visibleChoices[(next + visibleChoices.length) % visibleChoices.length].key)
    }
  }

  const triggerHeight = desktop ? 'h-7 rounded-md text-xs' : 'h-11 rounded-lg text-[13px]'
  const popoverClass =
    'z-50 overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-xl outline-none'

  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5">
      <Popover.Root open={panel === 'model'} onOpenChange={(open) => onPanelChange('model', open)}>
        <Popover.Trigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={`选择模型 · ${agentName} · ${label}`}
            aria-keyshortcuts="Control+Shift+M Meta+Shift+M"
            title={`${agentName} · ${label}${efforts.length ? ` · 思考强度 ${effortDisplayName(activeEffort)}` : ''}`}
            className={cn(
              'max-w-64 min-w-0 shrink font-medium data-[state=open]:bg-accent',
              desktop ? 'gap-1.5 px-1.5' : 'gap-1 px-1 has-[>svg]:px-1',
              triggerHeight,
            )}
          >
            <ProviderIcon provider={provider} />
            <span className="min-w-0 truncate">{label}</span>
            <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            ref={contentRef}
            aria-label="选择模型"
            side="top"
            align="start"
            sideOffset={8}
            collisionPadding={8}
            onOpenAutoFocus={(event) => {
              event.preventDefault()
              // A chat may have stayed open for longer than the model TTL.
              for (const group of groups) {
                if (usable(group) && group.models.length) void readModels(runner, group.id).catch(() => undefined)
              }
              setScope(null)
              setShowAgents(false)
              setQuery('')
              setHighlighted(undefined)
              const saved = readPreferences(storageKey, preferences)
              setPreferences(saved)
              const recent = saved.recent.filter((key) => choices.some((choice) => choice.key === key))
              setRecentAtOpen(recent.length || !model ? recent : [selectedKey])
              if (window.matchMedia('(min-width: 601px) and (pointer: fine)').matches) searchRef.current?.focus()
              else contentRef.current?.focus()
            }}
            onCloseAutoFocus={() => setEffortTarget(undefined)}
            onEscapeKeyDown={(event) => {
              if (showAgents && window.matchMedia('(max-width: 600px)').matches) {
                event.preventDefault()
                setShowAgents(false)
                scopeRef.current?.focus()
              }
            }}
            className={cn(
              popoverClass,
              'flex w-[33.625rem] max-w-[calc(100vw-1rem)] max-h-[min(35.625rem,var(--radix-popover-content-available-height))] flex-col',
            )}
          >
            <div className="flex shrink-0 items-center gap-2.5 border-b border-border px-3.5 py-2.5 min-[601px]:py-3">
              <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <input
                ref={searchRef}
                type="search"
                aria-label="搜索模型或 Agent"
                placeholder="搜索模型或 Agent"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onFocus={() => setEffortTarget(undefined)}
                onChange={(event) => {
                  setQuery(event.currentTarget.value)
                  setScope(null)
                  setShowAgents(false)
                  setHighlighted(undefined)
                  if (resultsRef.current) resultsRef.current.scrollTop = 0
                }}
                onKeyDown={onSearchKeyDown}
                className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground min-[601px]:text-sm"
              />
              <Popover.Close
                aria-label="关闭模型选择"
                className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-accent"
              >
                Esc
              </Popover.Close>
            </div>

            {hasAgentFilters && (
              <button
                type="button"
                ref={scopeRef}
                aria-expanded={showAgents}
                aria-controls={filterId}
                onClick={() => {
                  setEffortTarget(undefined)
                  setShowAgents((open) => !open)
                }}
                className="mx-2 mt-2 flex min-h-10 shrink-0 items-center justify-between gap-2 rounded-lg bg-muted px-3 text-xs min-[601px]:hidden"
              >
                <span className="min-w-0 truncate font-medium">
                  {filter ? filter.displayName : `全部 Agent · ${groups.length}`}
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                  切换 Agent
                  <ChevronDown aria-hidden="true" className={cn('size-3.5', showAgents && 'rotate-180')} />
                </span>
              </button>
            )}

            <div className={cn('flex min-h-0', hasAgentFilters && 'h-[22rem] min-[601px]:h-[25.25rem]')}>
              {hasAgentFilters && (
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
                      aria-pressed={id === (filter?.id ?? null)}
                      onClick={() => filterBy(id)}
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
              )}

              <section
                ref={resultsRef}
                aria-label="模型列表"
                className={cn(
                  'scroll-y min-w-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-1.5',
                  showAgents && 'hidden min-[601px]:block',
                )}
              >
                {sections.map(
                  (section) =>
                    section.choices.length > 0 && (
                      <section key={section.label} aria-label={section.label}>
                        {section.label && (
                          <h3 className="px-2.5 pb-1 pt-2.5 text-[11px] font-medium text-muted-foreground">
                            {section.label}
                          </h3>
                        )}
                        {section.choices.map((choice) => {
                          const selected = choice.key === selectedKey
                          const active = choice.key === highlighted
                          const starred = preferences.favorites.includes(choice.key)
                          const name = `${choice.agent.displayName} · ${choice.name}`
                          return (
                            <div
                              key={choice.key}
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
                                onClick={() => choose(choice)}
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
                                onClick={() => favorite(choice)}
                              >
                                <Star aria-hidden="true" className={cn('size-4', starred && 'fill-current')} />
                              </button>
                              <span aria-hidden="true" className="grid w-5 shrink-0 place-items-center">
                                {selected && <Check className="size-4" />}
                              </span>
                            </div>
                          )
                        })}
                      </section>
                    ),
                )}
                {!visibleChoices.length && search && (
                  <div className="flex items-center justify-center gap-1 px-2 py-4 text-xs text-muted-foreground">
                    没有匹配的模型
                    <Button type="button" variant="ghost" size="sm" onClick={() => filterBy(null)}>
                      查看全部
                    </Button>
                  </div>
                )}
                {statusGroups.map((group) => (
                  <CatalogueStatus
                    key={group.id}
                    group={group}
                    showAgent={hasAgentFilters && !filter}
                    onRetry={onRetryModels}
                  />
                ))}
                {highlighted && (
                  <span role="status" className="sr-only">
                    {visibleChoices.find((choice) => choice.key === highlighted)?.name}
                  </span>
                )}
              </section>
            </div>

            {(efforts.length > 0 || (choosingEffort && inspectionModel)) && (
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
                    onChange={chooseEffort}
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
                          onClick={() => setFinishedInspection(undefined)}
                        >
                          重试
                        </button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="ml-auto shrink-0"
                          onClick={() => chooseEffort('')}
                        >
                          使用自动
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            <footer className="hidden shrink-0 gap-3 border-t border-border px-3.5 py-2 text-[11px] text-muted-foreground min-[601px]:flex [@media(max-height:550px)]:hidden">
              <span>{choosingEffort ? '← → 切换强度' : '↑ ↓ 选择'}</span>
              <span>↵ 确认</span>
              {hasAgentFilters && !choosingEffort && <span>← → 切换 Agent</span>}
            </footer>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <AccountQuotaButton
        model={selected?.displayName || model}
        key={provider}
        provider={provider}
        name={agentName}
        visible={visible}
        desktop={desktop}
        open={panel === 'quota'}
        onOpenChange={(open) => onPanelChange('quota', open)}
      />
    </div>
  )
}
