import { cn } from 'cn'
import { ChevronDown, Search } from 'lucide-react'
import { Popover } from 'radix-ui'
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import { runnerStorageKey } from '../lib/runner'
import { inspectModelEfforts, readModels } from '../lib/modelCache'
import { useRunnerId } from '../lib/runnerScope'
import AccountQuotaButton from './AccountQuotaButton'
import ProviderIcon from './ProviderIcon'
import { Button } from './ui/button'
import {
  buildModelSections,
  type ComposerModelCatalog,
  type ComposerModelGroup,
  DEFAULT_MODEL,
  effortDisplayName,
  MAX_RECENT_MODELS,
  type ModelChoice,
  type ModelPickerPanel,
  type Preferences,
  matches,
  modelDisplayName,
  modelKey,
  normalize,
  readPreferences,
  usable,
} from './composer/modelPickerUtils'
import {
  CatalogueStatus,
  DesktopEffortSelect,
  ModelChoiceRow,
  ModelPickerAgentNav,
  ModelPickerEffortBar,
} from './composer/ModelPickerSubcomponents'

export { effortDisplayName, type ComposerModelCatalog, type ComposerModelGroup, type ModelPickerPanel }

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
  const sections = buildModelSections({
    choices,
    filter,
    search,
    recentAtOpen,
    favorites: preferences.favorites,
  })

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
    updatePreferences((cur) => ({
      ...cur,
      recent: [choice.key, ...cur.recent.filter((key) => key !== choice.key)].slice(0, MAX_RECENT_MODELS),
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
    updatePreferences((cur) => ({
      ...cur,
      favorites: cur.favorites.includes(choice.key)
        ? cur.favorites.filter((key) => key !== choice.key)
        : [choice.key, ...cur.favorites],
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
                <ModelPickerAgentNav
                  filterId={filterId}
                  showAgents={showAgents}
                  filters={filters}
                  activeFilterId={filter?.id ?? null}
                  onSelect={filterBy}
                />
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
                        {section.choices.map((choice) => (
                          <ModelChoiceRow
                            key={choice.key}
                            choice={choice}
                            selected={choice.key === selectedKey}
                            active={choice.key === highlighted}
                            starred={preferences.favorites.includes(choice.key)}
                            hasAgentFilters={hasAgentFilters}
                            highlightedRef={highlightedRef}
                            onChoose={() => choose(choice)}
                            onFavorite={() => favorite(choice)}
                          />
                        ))}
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
              <ModelPickerEffortBar
                selectedKey={selectedKey}
                label={label}
                efforts={efforts}
                activeEffort={activeEffort}
                choosingEffort={choosingEffort}
                inspectionModel={inspectionModel}
                finishedInspection={finishedInspection}
                onChooseEffort={chooseEffort}
                onRetryInspection={() => setFinishedInspection(undefined)}
              />
            )}
            <footer className="hidden shrink-0 gap-3 border-t border-border px-3.5 py-2 text-[11px] text-muted-foreground min-[601px]:flex [@media(max-height:550px)]:hidden">
              <span>{choosingEffort ? '← → 切换强度' : '↑ ↓ 选择'}</span>
              <span>↵ 确认</span>
              {hasAgentFilters && !choosingEffort && <span>← → 切换 Agent</span>}
            </footer>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      {desktop && efforts.length > 0 && (
        <DesktopEffortSelect
          efforts={efforts}
          activeEffort={activeEffort}
          visible={visible}
          open={panel === 'effort'}
          disabled={disabled}
          onOpenChange={(open) => onPanelChange('effort', open)}
          onChange={onEffortChange}
        />
      )}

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
