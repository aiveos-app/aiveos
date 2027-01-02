import { useContext, useState } from 'react'
import { cn } from 'cn'
import { Monitor } from 'lucide-react'
import { useRunnerSnapshot } from '../lib/runnerSnapshot'
import { SwitchRunnerContext, useRunnerId } from '../lib/runnerScope'
import { runnerSwitchUrl } from '../lib/runner'
import RunnerConnectionStatus from './RunnerConnectionStatus'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectValue, SelectTrigger } from './ui/select'

export default function RunnerSelector({
  compact = false,
  workbench = false,
  showName = false,
  pill = false,
}: {
  compact?: boolean
  workbench?: boolean
  showName?: boolean
  pill?: boolean
}) {
  const runnerId = useRunnerId()
  const switchRunner = useContext(SwitchRunnerContext)
  const snapshot = useRunnerSnapshot()
  const runners = snapshot?.data.filter((runner) => runner.workbenchEnabled !== false) ?? []
  const [open, setOpen] = useState(false)
  if (!runnerId) return null
  const selected = runners.find((runner) => runner.id === runnerId)
  if (snapshot && !selected) return null
  const choices = runners.length ? runners : [{ id: runnerId, name: runnerId, online: false, lastSeen: null }]
  const status = !selected ? '连接中' : selected.online ? '在线' : '离线'
  const dot = !selected ? 'bg-warning' : selected.online ? 'bg-success' : 'bg-muted-foreground'
  const namedCompact = compact && showName
  const iconOnly = compact && !showName
  return (
    <div
      className={
        namedCompact
          ? 'flex min-w-0 items-center'
          : compact
            ? 'flex shrink-0 items-center'
            : 'safe-top flex shrink-0 items-center gap-3 border-b border-border bg-background px-4 py-2 text-sm'
      }
    >
      {!compact && <span className="shrink-0 text-muted-foreground">执行机器</span>}
      <Select
        open={open}
        onOpenChange={setOpen}
        value={runnerId}
        onValueChange={(value) => {
          if (value === runnerId) return
          const url = runnerSwitchUrl(value)
          if (switchRunner && !workbench) switchRunner(url)
          else window.location.assign(url)
        }}
      >
        <SelectTrigger
          id="runner-select"
          aria-label={`执行机器：${selected?.name ?? runnerId}，${status}`}
          title={`${selected?.name ?? runnerId} · ${status}`}
          className={
            workbench
              ? 'h-[29px] max-w-[135px] min-w-0 gap-1.5 rounded-md border border-border bg-transparent px-2 text-[11px] text-muted-foreground shadow-none data-[size=default]:h-[29px] dark:bg-transparent dark:hover:bg-secondary'
              : pill
                ? 'h-7 max-w-[144px] min-w-0 gap-1.5 rounded-full border border-white/8 bg-white/[0.05] px-2.5 text-[12px] font-medium text-foreground/85 shadow-none transition-colors hover:bg-white/[0.09] hover:text-foreground data-[size=default]:h-7 focus-visible:ring-2 dark:bg-white/[0.05] dark:hover:bg-white/[0.09] [&>[data-slot=select-value]]:min-w-0 [&>svg]:size-3 [&>svg]:text-muted-foreground/80'
                : cn(
                    'h-11 rounded-xl font-medium shadow-none focus-visible:ring-2 data-[size=default]:h-11',
                    compact
                      ? 'min-w-11 border-0 bg-transparent dark:bg-transparent dark:hover:bg-transparent'
                      : 'min-w-0 flex-1 border-border/70 bg-secondary/60 dark:bg-secondary/60 dark:hover:bg-secondary',
                    namedCompact
                      ? 'max-w-full flex-1 gap-1 px-1.5 text-[13px] text-foreground/85 hover:text-foreground [&>[data-slot=select-value]]:min-w-0 [&>svg]:size-3.5'
                      : 'gap-1.5 px-2 text-xs',
                    iconOnly && 'shrink-0 justify-center text-muted-foreground [&>svg]:hidden',
                  )
          }
        >
          <SelectValue>
            <span className="relative flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`${iconOnly ? 'absolute top-0 right-0 ring-2 ring-background' : 'shrink-0'} size-1.5 rounded-full ${dot}`}
              />
              {workbench ? (
                <>
                  <Monitor aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.8} />
                  <span className="truncate">{selected?.name ?? runnerId}</span>
                </>
              ) : iconOnly ? (
                <Monitor aria-hidden="true" className="mr-1 size-[18px]" strokeWidth={1.8} />
              ) : (
                <span className="truncate">{selected?.name ?? runnerId}</span>
              )}
              <span className="sr-only">{status}</span>
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent
          position="popper"
          align={namedCompact && !pill ? 'end' : 'start'}
          sideOffset={pill ? 6 : undefined}
          className="min-w-56 max-w-[calc(100vw-24px)] rounded-xl border-border bg-popover p-1 shadow-xl"
        >
          <SelectGroup>
            <SelectLabel className="px-2 pb-2 text-[11px] font-normal">执行机器</SelectLabel>
            {choices.map((runner) => (
              <SelectItem
                key={runner.id}
                value={runner.id}
                textValue={runner.name}
                className={`min-h-11 rounded-lg py-2 ${namedCompact ? '*:[span]:last:min-w-0' : ''}`}
              >
                <span
                  className={`size-1.5 shrink-0 rounded-full ${runner.online ? 'bg-success' : 'bg-muted-foreground'}`}
                />
                <span
                  className={namedCompact ? 'min-w-0 wrap-anywhere whitespace-normal' : 'max-w-40 truncate'}
                  title={runner.name}
                >
                  {runner.name}
                </span>
                <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                  {open &&
                    (!selected ? (
                      '连接中'
                    ) : runner.id === runnerId ? (
                      <RunnerConnectionStatus runner={runner} />
                    ) : runner.online ? (
                      '在线'
                    ) : (
                      '离线'
                    ))}
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  )
}
