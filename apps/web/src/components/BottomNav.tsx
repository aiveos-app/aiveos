import { Bot, FolderOpen, MessageCircleMore, Settings, Terminal } from 'lucide-react'
import { NavLink, useLocation } from 'react-router-dom'
import { useRunnerId } from '../lib/runnerScope'
import { useRunnerUnreadSet } from '../lib/sessionUnread'
import ConnectionBanner from './ConnectionBanner'

export const TAB_RESELECT_EVENT = 'aiveos:tab-reselect'

const TABS = [
  { to: '/', label: '会话', icon: MessageCircleMore },
  { to: '/files', label: '文件', icon: FolderOpen },
  { to: '/bots', label: 'Bots', icon: Bot },
  { to: '/terminal', label: '终端', icon: Terminal },
  { to: '/settings', label: '设置', icon: Settings },
] as const

export default function BottomNav({ settingsSection }: { settingsSection: string | null }) {
  const settingsSearch = settingsSection ? `?${new URLSearchParams({ section: settingsSection })}` : ''
  const runnerId = useRunnerId()
  const hasUnread = useRunnerUnreadSet(runnerId).size > 0
  const location = useLocation()
  const currentPath = location.pathname.replace(/\/+$/, '').toLowerCase() || '/'

  return (
    <nav
      aria-label="主导航"
      className="safe-bottom shrink-0 border-t border-border/80 bg-background/92 backdrop-blur-2xl"
    >
      <ConnectionBanner />
      <div className="flex h-14 items-stretch justify-around px-1.5">
        {TABS.map(({ to, label, icon: Icon }) => {
          const isCurrent = currentPath === to
          return (
            <NavLink
              key={to}
              to={to === '/settings' ? { pathname: to, search: settingsSearch } : to}
              end={to === '/'}
              onClick={() => {
                if (isCurrent) {
                  window.dispatchEvent(new CustomEvent(TAB_RESELECT_EVENT, { detail: { path: to } }))
                }
              }}
              className={({ isActive }) =>
                `tap relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-[color,transform] duration-150 active:scale-95 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${
                  isActive ? 'font-semibold text-foreground' : 'text-muted-foreground active:text-foreground/90'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={`relative flex h-7 w-12 items-center justify-center rounded-full transition-colors duration-200 ${
                      isActive ? 'bg-secondary/95 ring-1 ring-white/8' : ''
                    }`}
                  >
                    <Icon aria-hidden="true" className="size-[19px]" strokeWidth={isActive ? 2.1 : 1.75} />
                    {to === '/' && hasUnread && !isActive && (
                      <>
                        <span
                          aria-hidden="true"
                          className="absolute top-1 right-2.5 size-2 rounded-full bg-unread ring-2 ring-background"
                        />
                        <span className="sr-only">有未读会话</span>
                      </>
                    )}
                  </span>
                  <span>{label}</span>
                </>
              )}
            </NavLink>
          )
        })}
      </div>
    </nav>
  )
}
