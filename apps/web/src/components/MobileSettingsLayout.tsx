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
      <header className="safe-top shrink-0 border-b border-border/75 bg-background/92 backdrop-blur-2xl">
        <div className="mx-auto flex min-h-13 max-w-xl items-center gap-2 px-2 py-1 sm:px-4">
          {back && (
            <button
              type="button"
              aria-label={backLabel}
              title={backLabel}
              onClick={back}
              className="tap size-10 shrink-0 rounded-xl text-muted-foreground transition-[transform,background-color,color] hover:text-foreground active:scale-90 active:bg-secondary/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <ChevronLeft aria-hidden="true" className="size-5" strokeWidth={2.1} />
            </button>
          )}
          <div className={`flex min-w-0 flex-1 items-center gap-2.5 ${back ? '' : 'ml-2'}`}>
            <h1
              ref={heading}
              tabIndex={-1}
              className={`shrink-0 leading-7 font-semibold tracking-tight outline-none ${
                section ? 'truncate text-[17px]' : 'text-[21px]'
              }`}
            >
              {title}
            </h1>
            {showRunner && !section && <RunnerSelector compact showName pill />}
          </div>
          {showRunner && section && (
            <div className="mr-1 shrink-0">
              <RunnerSelector compact showName pill />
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
                              className="flex min-h-[58px] w-full items-center gap-3 px-3.5 py-2.5 text-left transition-[background-color,transform] duration-100 hover:bg-secondary/55 active:scale-[0.992] active:bg-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                            >
                              <span className="grid size-8.5 shrink-0 place-items-center rounded-xl bg-secondary/75 text-foreground/85">
                                <Icon aria-hidden="true" className="size-[17px]" strokeWidth={1.8} />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block text-[14.5px] leading-5 font-medium text-foreground">
                                  {mobileLabel(id)}
                                </span>
                                <span
                                  id={`${descriptionId}-${id}`}
                                  className="mt-0.5 block text-[12px] leading-4 text-muted-foreground/85"
                                >
                                  {descriptions[id]}
                                </span>
                              </span>
                              <ChevronRight
                                aria-hidden="true"
                                className="size-4 shrink-0 text-muted-foreground/55"
                                strokeWidth={1.8}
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
