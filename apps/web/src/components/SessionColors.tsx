import type { SessionColor } from '@aiveos/protocol'
import { Check, CircleSlash } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import { useEffect } from 'react'
import { useRunnerId } from '../lib/runnerScope'
import { useColors, useSessionColor } from '../lib/sessionColors'
import { getRunnerSocket } from '../lib/ws'

const palette: Record<SessionColor, [string, string]> = {
  red: ['红色', '#ef6b73'],
  orange: ['橙色', '#f59e5b'],
  yellow: ['黄色', '#d4ad45'],
  green: ['绿色', '#42b883'],
  blue: ['蓝色', '#6096ea'],
  purple: ['紫色', '#a78bfa'],
  pink: ['粉色', '#e681b4'],
}

type Target = { scope?: string; id: string }

export function SessionMark({ scope, id, edge = 'left' }: Target & { edge?: 'top' | 'left' | 'right' | 'bottom' }) {
  const current = useRunnerId()
  const color = useSessionColor(scope ?? current, id)
  if (!color || !Object.hasOwn(palette, color)) return null
  const hex = palette[color][1]
  const fillRow = edge === 'left' || edge === 'right'
  return (
    <span
      aria-hidden="true"
      data-session-color={color}
      className={`pointer-events-none absolute rounded-[inherit] ${fillRow ? 'inset-0 opacity-100' : edge === 'top' ? 'inset-x-1 top-0 h-0.5' : 'inset-x-0 bottom-0 h-0.5'}`}
      style={
        fillRow
          ? {
              backgroundColor: `color-mix(in srgb, ${hex} 10%, transparent)`,
              boxShadow: `inset ${edge === 'right' ? '-3px' : '3px'} 0 ${hex}`,
            }
          : { backgroundColor: hex }
      }
    />
  )
}

export function SessionPalette({ scope, id, close, disabled }: Target & { close?: () => void; disabled?: boolean }) {
  const current = useRunnerId()
  const runner = scope ?? current
  const selected = useSessionColor(runner, id) ?? null
  const busy = useColors((state) => state.pending.has(JSON.stringify([runner, id])))
  return (
    <div className={close ? 'mb-2' : 'px-1 py-1'}>
      <div className="px-1.5 py-1 text-xs text-muted-foreground">会话颜色</div>
      <fieldset className="flex min-w-0 justify-between" aria-label="会话颜色">
        {[null, ...(Object.keys(palette) as SessionColor[])].map((color) => {
          const label = color ? palette[color][0] : '清除颜色'
          const active = selected === color
          const select = () => {
            if (!active) void getRunnerSocket(runner).setSessionColor(id, color)
            close?.()
          }
          const props = { 'aria-label': label, title: label, disabled: disabled || busy }
          return close ? (
            <button
              key={label}
              type="button"
              {...props}
              aria-pressed={active}
              onClick={select}
              className="grid h-11 flex-1 place-items-center rounded-md active:bg-accent disabled:opacity-50"
            >
              <ColorSwatch color={color} active={active} />
            </button>
          ) : (
            <ContextMenu.CheckboxItem
              key={label}
              {...props}
              checked={active}
              onSelect={select}
              className="grid size-8 cursor-pointer place-items-center rounded-md outline-none data-[highlighted]:bg-accent data-[disabled]:opacity-50"
            >
              <ColorSwatch color={color} active={active} />
            </ContextMenu.CheckboxItem>
          )
        })}
      </fieldset>
    </div>
  )
}

function ColorSwatch({ color, active }: { color: SessionColor | null; active: boolean }) {
  if (!color) return <CircleSlash className="size-5 text-muted-foreground" />
  return (
    <span className="grid size-5 place-items-center rounded-full" style={{ backgroundColor: palette[color][1] }}>
      {active && <Check className="size-3.5 text-black/80" strokeWidth={3} />}
    </span>
  )
}

export function SessionColorError() {
  const error = useColors((state) => state.error)
  useEffect(() => {
    if (!error) return
    const timer = setTimeout(() => useColors.setState({ error: undefined }), 4500)
    return () => clearTimeout(timer)
  }, [error])
  return error ? (
    <div
      role="alert"
      className="fixed bottom-24 left-1/2 z-50 w-max max-w-[90vw] -translate-x-1/2 rounded-lg border border-border bg-popover px-4 py-2 text-sm text-destructive shadow-lg"
    >
      {error}
    </div>
  ) : null
}
