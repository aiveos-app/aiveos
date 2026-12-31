import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import RunnerSelector from './RunnerSelector'
import { settingsSections, type SettingsSectionId } from './desktop/DesktopSettingsLayout'

const runnerSections: readonly SettingsSectionId[] = ['agents', 'workspace', 'memory', 'system']

const groups: readonly { label: string; sections: readonly SettingsSectionId[] }[] = [
  { label: '执行机设置', sections: runnerSections },
  { label: '管理', sections: ['runners', 'updates'] },
  { label: '应用', sections: ['notifications', 'workbench', 'security', 'about'] },
]

const descriptions: Record<SettingsSectionId, string> = {
  agents: '运行时、模型与扩展',
  workspace: '默认目录与访问范围',
  memory: '记忆、技能与后台任务',
  runners: '添加执行机、管理令牌',
  updates: '检查版本与升级',
  notifications: '桌面通知、提示音与 Web Push',
  system: '实时连接与构建信息',
  workbench: '界面与交互偏好',
  security: '连接保护与登录会话',
  about: '项目信息与源码',
}

function mobileLabel(section: SettingsSectionId) {
  return section === 'runners' ? '管理执行机' : settingsSections[section].label
}

export default function MobileSettingsLayout({
  section,
  onSectionChange,
  onBackToOverview,
  hiddenSections,
  onBack,
  children,
}: {
  section: SettingsSectionId | null
  onSectionChange: (section: SettingsSectionId) => void
  onBackToOverview: () => void
  hiddenSections: readonly SettingsSectionId[]
  onBack?: () => void
  children: ReactNode
}) {
  const title = section ? mobileLabel(section) : '设置'
  const back = section ? onBackToOverview : onBack
  const backLabel = section ? '返回设置' : '返回工作台'
  const showRunner = !section || runnerSections.includes(section) || section === 'updates'
  const descriptionId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const previousSection = useRef(section)
  const overviewScroll = useRef(0)
  const overviewSelection = useRef<SettingsSectionId | null>(null)

  useLayoutEffect(() => {
    const previous = previousSection.current
    previousSection.current = section
    if (previous === section) return

    if (!section && previous && scroller.current) {
      const entry =
        overviewSelection.current === previous
          ? scroller.current.querySelector<HTMLButtonElement>(`[data-settings-section="${previous}"]`)
          : null
      const target = entry ?? heading.current
      scroller.current.scrollTop = overviewScroll.current
      target?.focus({ preventScroll: true })
      return
    }
    heading.current?.focus({ preventScroll: true })
  }, [section])

  return (
    <>
      <header className="safe-top shrink-0 border-b border-border bg-background px-4 sm:px-6">
        <div className={`mx-auto flex max-w-xl items-center ${section ? 'min-h-14' : 'min-h-18'}`}>
          {back && (
            <button
              type="button"
              aria-label={backLabel}
              title={backLabel}
              onClick={back}
              className="tap -ml-2.5 mr-1 shrink-0 rounded-xl text-muted-foreground transition-colors hover:bg-secondary/65 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring active:bg-secondary"
            >
              <ChevronLeft aria-hidden="true" className="size-6" strokeWidth={1.8} />
            </button>
          )}
          <h1
            ref={heading}
            tabIndex={-1}
            className={`min-w-0 flex-1 font-semibold tracking-tight outline-none ${section ? 'text-lg' : 'text-[28px]'}`}
          >
            {title}
          </h1>
          {showRunner && (
            <div className="min-w-0 max-w-[45%] has-[button]:ml-2">
              <RunnerSelector compact showName />
            </div>
          )}
        </div>
      </header>

      <div
        key={section ?? 'overview'}
        ref={scroller}
        onScroll={
          section
            ? undefined
            : (event) => {
                overviewScroll.current = event.currentTarget.scrollTop
              }
        }
        className="scroll-y min-h-0 flex-1 overscroll-y-contain px-4 sm:px-6"
      >
        <div className="mx-auto max-w-xl pt-4 pb-8">
          {section ? (
            children
          ) : (
            <nav aria-label="设置分类" className="space-y-5">
              {groups.map(({ label, sections }) => {
                const visible = sections.filter((id) => !hiddenSections.includes(id))
                if (!visible.length) return null

                return (
                  <section key={label} aria-label={label}>
                    <h2 className="mb-2 px-1 text-xs font-medium text-muted-foreground">{label}</h2>
                    <ul className="overflow-hidden rounded-2xl border border-border bg-card">
                      {visible.map((id) => {
                        const { icon: Icon } = settingsSections[id]
                        return (
                          <li
                            key={id}
                            className="relative after:pointer-events-none after:absolute after:right-0 after:bottom-0 after:left-14 after:border-b after:border-border/80 last:after:hidden"
                          >
                            <button
                              type="button"
                              data-settings-section={id}
                              aria-label={mobileLabel(id)}
                              aria-describedby={`${descriptionId}-${id}`}
                              onClick={() => {
                                overviewSelection.current = id
                                onSectionChange(id)
                              }}
                              className="flex min-h-[58px] w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-secondary/55 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring active:bg-secondary"
                            >
                              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-secondary/75 text-foreground/80">
                                <Icon aria-hidden="true" className="size-[17px]" strokeWidth={1.75} />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block text-sm/5 font-medium text-foreground">{mobileLabel(id)}</span>
                                <span id={`${descriptionId}-${id}`} className="block text-xs/4 text-muted-foreground">
                                  {descriptions[id]}
                                </span>
                              </span>
                              <ChevronRight
                                aria-hidden="true"
                                className="size-4 shrink-0 text-muted-foreground/70"
                                strokeWidth={1.7}
                              />
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                )
              })}
            </nav>
          )}
        </div>
      </div>
    </>
  )
}

export function MobileSettingsSection({
  section,
  action,
  children,
}: {
  section: SettingsSectionId
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section aria-label={mobileLabel(section)}>
      {action && (
        <div className="mb-2 flex justify-end [&_[data-slot=button]]:min-h-11 [&_[data-slot=button]]:min-w-11">
          {action}
        </div>
      )}
      {section === 'memory' || section === 'security' ? (
        children
      ) : (
        <div className="overflow-hidden divide-y divide-border/70 rounded-2xl border border-border bg-card">
          {children}
        </div>
      )}
    </section>
  )
}
