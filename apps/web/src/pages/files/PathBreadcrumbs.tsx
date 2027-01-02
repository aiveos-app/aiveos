import type { Project } from '@aiveos/protocol'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useMemo } from 'react'
import { parentPath, workspaceRootFor } from '../../lib/workspace'

export interface BreadcrumbCrumb {
  label: string
  path: string
}

export function buildBreadcrumbs(currentPath: string, projects: Project[], mountedAccess: boolean): BreadcrumbCrumb[] {
  if (!currentPath) return []
  const crumbs: BreadcrumbCrumb[] = []
  let cursor = currentPath
  const seen = new Set<string>()
  while (cursor && !seen.has(cursor) && crumbs.length < 12) {
    seen.add(cursor)
    const allowed = mountedAccess || Boolean(workspaceRootFor(projects, cursor))
    if (!allowed && crumbs.length > 0) break
    const parent = parentPath(cursor)
    const label = cursor.split(/[\\/]/).filter(Boolean).at(-1) ?? cursor
    crumbs.push({ label, path: cursor })
    if (!parent || parent === cursor) break
    cursor = parent
  }
  return crumbs.reverse()
}

export default function PathBreadcrumbs({
  path,
  projects,
  mountedAccess,
  canGoBack = false,
  onGoBack,
  onNavigate,
}: {
  path: string
  projects: Project[]
  mountedAccess: boolean
  canGoBack?: boolean
  onGoBack?: () => void
  onNavigate: (nextPath: string) => void
}) {
  const crumbs = useMemo(() => buildBreadcrumbs(path, projects, mountedAccess), [path, projects, mountedAccess])

  if (!canGoBack && crumbs.length < 2) return null

  return (
    <div className="flex items-center gap-1.5 px-3.5 pt-0.5 pb-2">
      {canGoBack && onGoBack && (
        <>
          <button
            type="button"
            onClick={onGoBack}
            aria-label="上一级"
            title="返回上一层"
            className="inline-flex h-7 shrink-0 items-center justify-center rounded-lg border border-border/75 bg-secondary/65 px-2 text-foreground/90 transition-[background-color,transform] duration-150 hover:bg-secondary active:scale-95 active:bg-raised focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronLeft aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
          </button>
          <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-border/70" />
        </>
      )}

      <nav
        key={path}
        ref={(el) => {
          if (el) el.scrollLeft = el.scrollWidth
        }}
        aria-label="目录路径"
        className="scroll-x flex min-w-0 flex-1 items-center gap-0.5 text-[11.5px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {crumbs.map((crumb, index) => {
          const isLast = index === crumbs.length - 1
          return (
            <span key={crumb.path} className="inline-flex shrink-0 items-center gap-0.5">
              {index > 0 && <ChevronRight aria-hidden="true" className="size-3 shrink-0 text-muted-foreground/45" />}
              {isLast ? (
                <span className="rounded-md bg-secondary/75 px-1.5 py-0.5 font-medium text-foreground">
                  {crumb.label}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => onNavigate(crumb.path)}
                  className="rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:text-foreground active:bg-secondary"
                >
                  {crumb.label}
                </button>
              )}
            </span>
          )
        })}
      </nav>
    </div>
  )
}
