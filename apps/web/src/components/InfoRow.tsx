import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import Sheet from './Sheet'
import { useDesktopSettings } from './desktop/DesktopSettingsLayout'

export function InfoRow({
  label,
  dialogTitle,
  value,
  action,
  children,
}: {
  label: string
  dialogTitle?: string
  value?: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
}) {
  const desktop = useDesktopSettings()
  const [open, setOpen] = useState(false)
  return (
    <>
      <div className="flex min-w-0 items-center">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`${label}详情`}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={`flex min-w-0 flex-1 items-center gap-3 text-left transition-colors active:bg-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${desktop ? 'min-h-11 px-3 hover:bg-secondary/60' : 'min-h-14 px-4'}`}
        >
          <span
            className={`font-medium text-foreground/90 ${desktop ? 'min-w-0 truncate text-sm' : 'shrink-0 text-sm'}`}
            title={desktop ? label : undefined}
          >
            {label}
          </span>
          <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{value}</span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/60" />
        </button>
        {action && (
          <div
            className={`shrink-0 pr-2 ${desktop ? '[&_.tap]:size-7 [&_.tap]:min-h-7 [&_.tap]:min-w-7 [&_.tap]:rounded-md' : ''}`}
          >
            {action}
          </div>
        )}
      </div>
      {open && (
        <Sheet
          title={dialogTitle ?? label}
          wrapTitle={Boolean(dialogTitle)}
          closeLabel="完成"
          onClose={() => setOpen(false)}
          className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl"
        >
          <div className="space-y-5 px-5 pt-4 pb-6 text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {children}
          </div>
        </Sheet>
      )}
    </>
  )
}
