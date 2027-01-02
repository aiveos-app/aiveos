import type { Project } from '@aiveos/protocol'
import { FolderGit2, Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

const LONG_PRESS_MS = 420

function haptic(ms = 12) {
  try {
    navigator.vibrate?.(ms)
  } catch {
    // Ignored when unsupported.
  }
}

export default function NewSessionFab({
  embedded = false,
  compact = false,
  disabled = false,
  projects,
  activeProject,
  onCreate,
}: {
  embedded?: boolean
  compact?: boolean
  disabled?: boolean
  projects: Project[]
  activeProject: Project | null
  onCreate: (cwd?: string) => void
}) {
  const [quickMenuOpen, setQuickMenuOpen] = useState(false)
  const timerRef = useRef<number | null>(null)
  const longPressedRef = useRef(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => clearTimer, [clearTimer])

  useEffect(() => {
    if (!quickMenuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current?.contains(event.target as Node)) return
      setQuickMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setQuickMenuOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [quickMenuOpen])

  const showLabel = !embedded && !compact

  return (
    <div ref={containerRef} className="absolute right-4 bottom-3.5 z-20 flex flex-col items-end gap-2">
      {quickMenuOpen && projects.length > 1 && (
        <div
          role="menu"
          aria-label="选择项目快速新建会话"
          className="w-56 overflow-hidden rounded-2xl border border-white/12 bg-popover/95 p-1.5 shadow-[0_14px_36px_rgba(0,0,0,0.65)] backdrop-blur-xl animate-in fade-in zoom-in-95 duration-150"
        >
          <div className="px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">选择项目新建会话</div>
          <div className="max-h-56 overflow-y-auto">
            {projects.map((project) => {
              const isCurrent = activeProject?.id === project.id
              return (
                <button
                  key={project.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setQuickMenuOpen(false)
                    onCreate(project.path)
                  }}
                  className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2.5 text-left text-[13px] transition-colors active:bg-raised ${
                    isCurrent
                      ? 'bg-secondary/80 font-medium text-foreground'
                      : 'text-foreground/90 hover:bg-secondary/50'
                  }`}
                >
                  <FolderGit2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  {project.gitBranch && (
                    <span className="max-w-[72px] shrink-0 truncate text-[10px] text-muted-foreground/75">
                      {project.gitBranch}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}

      <button
        type="button"
        disabled={disabled}
        aria-label="新建会话"
        title={projects.length > 1 ? '新建会话（长按选项目）' : '新建会话'}
        onPointerDown={(event) => {
          if (disabled || projects.length <= 1 || event.button !== 0) return
          longPressedRef.current = false
          clearTimer()
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null
            longPressedRef.current = true
            haptic(12)
            setQuickMenuOpen(true)
          }, LONG_PRESS_MS)
        }}
        onPointerUp={clearTimer}
        onPointerCancel={clearTimer}
        onPointerLeave={clearTimer}
        onContextMenu={(event) => {
          if (projects.length > 1) {
            event.preventDefault()
            setQuickMenuOpen(true)
          }
        }}
        onClick={() => {
          if (longPressedRef.current) {
            longPressedRef.current = false
            return
          }
          setQuickMenuOpen(false)
          onCreate()
        }}
        className={`tap inline-flex items-center justify-center rounded-full border border-white/15 bg-card/92 text-foreground shadow-[0_10px_28px_rgba(0,0,0,0.62)] ring-1 ring-inset ring-white/8 backdrop-blur-xl transition-[width,padding,transform,background-color] duration-200 active:scale-95 active:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40 ${
          embedded ? 'size-11' : showLabel ? 'h-12 gap-1.5 pr-4 pl-3' : 'size-12'
        }`}
      >
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-foreground text-background">
          <Plus aria-hidden="true" className="size-4" strokeWidth={2.5} />
        </span>
        {showLabel && <span className="text-[14px] font-semibold tracking-tight whitespace-nowrap">新会话</span>}
      </button>
    </div>
  )
}
