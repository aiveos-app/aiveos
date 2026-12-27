import { useMemo, useState } from 'react'
import { RefreshCw, Search, X } from 'lucide-react'
import { BOT_ICON_PRESETS, type BotIconPreset, DEFAULT_BOT_ICON, PRESET_MAP } from './botIcons/vectorPresets'
import { BOT_EMOJI_GROUPS, type BotEmojiPreset, QUICK_PICKS } from './botIcons/emojiPresets'

export { BOT_EMOJI_GROUPS, BOT_ICON_PRESETS, DEFAULT_BOT_ICON, type BotEmojiPreset, type BotIconPreset }

const ALL_RANDOM_ICONS = [
  ...BOT_EMOJI_GROUPS.flatMap((g) => g.items.map((i) => i.emoji)),
  ...BOT_ICON_PRESETS.map((p) => p.id),
]

export function randomBotIcon(exclude?: string): string {
  const pool = exclude ? ALL_RANDOM_ICONS.filter((item) => item !== exclude) : ALL_RANDOM_ICONS
  if (!pool.length) return DEFAULT_BOT_ICON
  return pool[Math.floor(Math.random() * pool.length)]
}

export function isBotChatTab(tab: { kind: string; isBot?: boolean; cwd?: string } | undefined | null): boolean {
  if (tab?.kind !== 'chat') return false
  return Boolean(tab.isBot || /[\\/]bot-workspaces[\\/]/.test(tab.cwd ?? ''))
}

export function botBadgeClass(icon?: string): string {
  const key = icon?.trim() || DEFAULT_BOT_ICON
  const preset = PRESET_MAP.get(key)
  if (preset) return preset.badgeClass
  return 'bg-primary/12 ring-primary/25'
}

export function BotIcon({ icon, className = 'size-4' }: { icon?: string; className?: string }) {
  const key = icon?.trim() || DEFAULT_BOT_ICON
  const preset = PRESET_MAP.get(key)
  if (preset) {
    const Icon = preset.icon
    return <Icon className={`${className} shrink-0 ${preset.colorClass}`} strokeWidth={1.85} />
  }
  return (
    <span
      aria-hidden="true"
      className={`${className} inline-flex shrink-0 items-center justify-center leading-none select-none`}
    >
      {key}
    </span>
  )
}

type PickerTab = 'animals' | 'robots' | 'plants' | 'vector'

const PICKER_TABS: { id: PickerTab; label: string }[] = [
  { id: 'animals', label: '动物' },
  { id: 'robots', label: '机器人/头像' },
  { id: 'plants', label: '植物' },
  { id: 'vector', label: '极简矢量' },
]

export function BotIconPicker({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const [expanded, setExpanded] = useState(false)
  const [tab, setTab] = useState<PickerTab>('animals')
  const [query, setQuery] = useState('')

  const current = value.trim() || DEFAULT_BOT_ICON
  const trimmedQuery = query.trim().toLowerCase()

  const searchResults = useMemo(() => {
    if (!trimmedQuery) return null
    const vectors = BOT_ICON_PRESETS.filter(
      (p) => p.label.toLowerCase().includes(trimmedQuery) || p.keywords.toLowerCase().includes(trimmedQuery),
    ).map((p) => ({ value: p.id, label: p.label }))
    const emojis = BOT_EMOJI_GROUPS.flatMap((g) => g.items)
      .filter((e) => e.label.toLowerCase().includes(trimmedQuery) || e.keywords.toLowerCase().includes(trimmedQuery))
      .map((e) => ({ value: e.emoji, label: e.label }))
    return [...emojis, ...vectors]
  }, [trimmedQuery])

  const activeItems = useMemo(() => {
    if (searchResults) return searchResults
    if (tab === 'vector') return BOT_ICON_PRESETS.map((p) => ({ value: p.id, label: p.label }))
    const group = BOT_EMOJI_GROUPS.find((g) => g.id === tab)
    return (group?.items ?? []).map((e) => ({ value: e.emoji, label: e.label }))
  }, [searchResults, tab])

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-muted-foreground">图标（不受切换 Agent 影响）</span>
        <div className="flex items-center gap-1.5">
          <span className={`flex size-8 items-center justify-center rounded-lg ring-1 ${botBadgeClass(current)}`}>
            <BotIcon icon={current} className="size-4 text-base" />
          </span>
          <button
            type="button"
            title="随机换一个图标"
            aria-label="随机换一个图标"
            onClick={() => onChange(randomBotIcon(current))}
            className="flex size-8 items-center justify-center rounded-lg border border-input bg-secondary/60 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <RefreshCw className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="h-8 rounded-lg border border-input bg-secondary/60 px-3 text-xs text-foreground transition-colors hover:bg-secondary"
          >
            {expanded ? '收起' : '更多图标…'}
          </button>
        </div>
      </div>

      {/* Compact quick bar */}
      <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
        {QUICK_PICKS.map((item) => {
          const selected = current === item
          return (
            <button
              key={item}
              type="button"
              onClick={() => onChange(item)}
              className={`flex h-9 items-center justify-center rounded-lg border transition-colors ${
                selected ? 'border-primary bg-primary/15' : 'border-input bg-secondary/40 hover:bg-secondary'
              }`}
            >
              <BotIcon icon={item} className="size-4 text-base" />
            </button>
          )
        })}
      </div>

      {/* Expandable rich library drawer */}
      {expanded && (
        <div className="space-y-2.5 rounded-xl border border-input bg-secondary/35 p-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                placeholder="搜索（如：猫、狐狸、植物、机器人）"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="h-8 w-full rounded-lg border border-input bg-background pr-7 pl-8 text-xs outline-none focus:border-primary"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <input
              type="text"
              maxLength={8}
              placeholder="自定义 Emoji"
              value={
                PRESET_MAP.has(current) || BOT_EMOJI_GROUPS.some((g) => g.items.some((i) => i.emoji === current))
                  ? ''
                  : current
              }
              onChange={(e) => onChange(e.target.value || DEFAULT_BOT_ICON)}
              className="h-8 w-28 rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus:border-primary"
            />
          </div>

          {!trimmedQuery && (
            <div className="flex flex-wrap gap-1.5">
              {PICKER_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs transition-colors ${
                    tab === t.id
                      ? 'bg-primary font-medium text-primary-foreground'
                      : 'bg-background/70 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}

          <div className="grid max-h-48 grid-cols-7 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-9">
            {activeItems.length === 0 ? (
              <div className="col-span-full py-5 text-center text-xs text-muted-foreground">
                未找到匹配图标，可直接在右侧输入任意 Emoji
              </div>
            ) : (
              activeItems.map((item) => {
                const selected = current === item.value
                return (
                  <button
                    key={`${item.value}-${item.label}`}
                    type="button"
                    title={item.label}
                    onClick={() => onChange(item.value)}
                    className={`flex h-9 items-center justify-center rounded-lg border transition-colors ${
                      selected
                        ? 'border-primary bg-primary/15'
                        : 'border-transparent bg-background/60 hover:border-border hover:bg-background'
                    }`}
                  >
                    <BotIcon icon={item.value} className="size-4.5 text-base" />
                  </button>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}
