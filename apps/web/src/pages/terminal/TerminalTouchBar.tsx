import { Keyboard } from 'lucide-react'
import { workbenchRuntime } from '../../lib/runtime'
import { TERMINAL_KEYS } from './constants'

export interface TerminalTouchBarProps {
  embedded: boolean
  ctrlArmed: boolean
  moreKeys: boolean
  acceptingInput: boolean
  onToggleCtrl: () => void
  onToggleMoreKeys: () => void
  onSendInput: (data: string) => void
}

export function TerminalTouchBar({
  embedded,
  ctrlArmed,
  moreKeys,
  acceptingInput,
  onToggleCtrl,
  onToggleMoreKeys,
  onSendInput,
}: TerminalTouchBarProps) {
  return (
    <div className="shrink-0 border-t border-border bg-card">
      <div className="grid grid-cols-6 gap-1.5 px-2 py-2">
        <button
          type="button"
          onClick={onToggleCtrl}
          aria-pressed={ctrlArmed}
          aria-label={ctrlArmed ? '取消 Ctrl 组合键' : '按下 Ctrl 组合键'}
          onPointerDown={(event) => event.preventDefault()}
          disabled={!acceptingInput}
          className={`min-h-11 rounded-lg px-1 py-2 text-[12px] disabled:opacity-50 ${
            ctrlArmed ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground'
          }`}
        >
          Ctrl
        </button>
        {TERMINAL_KEYS.slice(0, 5).map((key) => (
          <button
            type="button"
            key={key.label}
            onClick={() => {
              workbenchRuntime().onHaptic?.('light')
              onSendInput(key.seq)
            }}
            onPointerDown={(event) => event.preventDefault()}
            disabled={!acceptingInput}
            className="min-h-11 rounded-lg bg-secondary px-1 py-2 font-mono text-[12px] text-foreground/90 active:bg-raised disabled:opacity-50"
          >
            {key.label}
          </button>
        ))}
      </div>
      {moreKeys && (
        <div className="grid grid-cols-4 gap-1.5 px-2 pb-2 min-[390px]:grid-cols-7">
          {TERMINAL_KEYS.slice(5).map((key) => (
            <button
              type="button"
              key={key.label}
              onClick={() => {
                workbenchRuntime().onHaptic?.('light')
                onSendInput(key.seq)
              }}
              onPointerDown={(event) => event.preventDefault()}
              disabled={!acceptingInput}
              className="min-h-11 rounded-lg bg-secondary px-1 font-mono text-[12px] text-foreground/90 active:bg-raised disabled:opacity-50"
            >
              {key.label}
            </button>
          ))}
        </div>
      )}
      {embedded && (
        <button
          type="button"
          aria-expanded={moreKeys}
          onClick={onToggleMoreKeys}
          className="flex min-h-10 w-full items-center justify-center gap-2 px-2 text-xs text-muted-foreground"
        >
          <Keyboard aria-hidden="true" className="size-4" />
          {moreKeys ? '收起按键' : '更多按键'}
        </button>
      )}
    </div>
  )
}
