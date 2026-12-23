import { Check } from 'lucide-react'
import Sheet from './Sheet'
import { Button } from './ui/button'
import { COMPACT_PREFS, DISPLAY_OPTIONS, useDisplayPrefs } from '../lib/displayPrefs'

/**
 * Global transcript visibility switches, reached from the chat header.
 *
 * The choices live in localStorage without a runner suffix, so they survive
 * switching runners.
 */
export default function DisplaySettings({ onDismiss }: { onDismiss: () => void }) {
  const prefs = useDisplayPrefs((state) => state.prefs)
  const toggle = useDisplayPrefs((state) => state.toggle)
  const reset = useDisplayPrefs((state) => state.reset)
  const applyCompactPreset = useDisplayPrefs((state) => state.compact)
  const autoFold = useDisplayPrefs((state) => state.autoFold)
  const isCompact = !prefs.autoCollapse && DISPLAY_OPTIONS.every(({ key }) => prefs[key] === COMPACT_PREFS[key])
  const isAll = !prefs.autoCollapse && DISPLAY_OPTIONS.every(({ key }) => !prefs[key])
  const options = prefs.autoCollapse
    ? [{ key: 'foldFailedCommands' as const, label: '折叠失败的命令和文件修改' }, ...DISPLAY_OPTIONS]
    : DISPLAY_OPTIONS
  const presets = [
    { label: '全部', selected: isAll, apply: reset },
    { label: '自动折叠', selected: prefs.autoCollapse, apply: autoFold },
    { label: '精简模式', selected: isCompact, apply: applyCompactPreset },
  ]

  return (
    <Sheet title="显示设置" onClose={onDismiss}>
      <div className="px-4 pt-1 pb-4">
        <div className="mb-3 grid grid-cols-3 gap-1 rounded-lg bg-secondary p-1">
          {presets.map(({ label, selected, apply }) => (
            <Button
              key={label}
              type="button"
              variant="ghost"
              aria-pressed={selected}
              onClick={apply}
              className="h-9 px-1 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground"
            >
              {selected && <Check aria-hidden="true" className="size-3" />}
              {label}
            </Button>
          ))}
        </div>
        <p className="pb-2 text-[12px] text-muted-foreground">
          {prefs.autoCollapse ? '过程步骤自动折叠，异常步骤高亮提示。' : '勾选要隐藏的内容。'} 设置全局生效。
        </p>
        <div className="divide-y divide-border">
          {options.map((option) => {
            const checked = prefs[option.key]
            return (
              <button
                key={option.key}
                type="button"
                aria-pressed={checked}
                onClick={() => toggle(option.key)}
                className="tap flex w-full items-center justify-between gap-3 py-3 text-left text-[15px] text-foreground/90 active:bg-secondary"
              >
                <span>{option.label}</span>
                <span
                  className={`flex size-5 shrink-0 items-center justify-center rounded-md border ${
                    checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border'
                  }`}
                >
                  {checked && <Check aria-hidden="true" className="size-3.5" strokeWidth={2.4} />}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </Sheet>
  )
}
