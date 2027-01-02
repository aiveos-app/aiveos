import { Bot, FolderOpen, MessageCircleMore, Settings, SquareTerminal } from 'lucide-react'
import { NavLink, useLocation } from 'react-router-dom'
import { useRunnerId } from '../lib/runnerScope'
import { useRunnerUnreadSet } from '../lib/sessionUnread'
import ConnectionBanner from './ConnectionBanner'

export const TAB_RESELECT_EVENT = 'aiveos:tab-reselect'

const TABS = [
  { to: '/', label: '会话', icon: MessageCircleMore },
  { to: '/files', label: '文件', icon: FolderOpen },
  { to: '/bots', label: 'Bots', icon: Bot },
  { to: '/terminal', label: '终端', icon: SquareTerminal },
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
      className="shrink-0 border-t border-white/[0.08] bg-background/88 pb-[max(env(safe-area-inset-bottom),0.375rem)] backdrop-blur-2xl"
    >
      <ConnectionBanner />
      <div className="flex h-[58px] items-center gap-1 px-2 pt-1.5">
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
                `relative flex h-[48px] flex-1 flex-col items-center justify-center gap-[3px] rounded-2xl text-[10.5px] leading-none transition-[color,background-color,transform] duration-150 active:scale-95 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${
                  isActive
                    ? 'bg-white/[0.08] font-semibold text-foreground ring-1 ring-inset ring-white/[0.08]'
                    : 'font-medium text-muted-foreground/75 hover:text-foreground/85 active:bg-white/[0.04]'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <span className="relative flex items-center justify-center">
                    <Icon aria-hidden="true" className="size-[20px]" strokeWidth={isActive ? 2.1 : 1.7} />
                    {to === '/' && hasUnread && !isActive && (
                      <>
                        <span
                          aria-hidden="true"
                          className="absolute -top-0.5 -right-1.5 size-2 rounded-full bg-unread shadow-[0_0_6px_var(--unread)] ring-2 ring-background"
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
