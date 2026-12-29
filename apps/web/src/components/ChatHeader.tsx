import { SessionMark } from './SessionColors'
import type { PlanStep, SessionStatus, SessionSummary, TurnStatus, Usage } from '@aiveos/protocol'
import { Check, SlidersHorizontal, Ellipsis, Folder, GitFork, Info, StickyNote } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { shortPath } from '../lib/format'
import { useDisplayPrefs } from '../lib/displayPrefs'
import { useMemoStore, useMemoTargetCount } from '../lib/memos'
import { useRunnerId } from '../lib/runnerScope'
import DisplaySettings from './DisplaySettings'
import SessionInfoDetails from './SessionInfo'
import Sheet from './Sheet'
import { Button } from './ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import PlanCard from './PlanCard'

const STATUS_PRESENTATION: Record<SessionStatus, { label: string; tone: string }> = {
  idle: { label: '空闲', tone: 'text-muted-foreground' },
  working: { label: '执行中', tone: 'text-success' },
  waitingApproval: { label: '等待授权', tone: 'text-warning' },
  waitingInput: { label: '等待输入', tone: 'text-warning' },
  error: { label: '出错', tone: 'text-destructive' },
}

export default function ChatHeader({
  runnerName,
  session,
  readOnly,
  status,
  turnStatus,
  usage,
  plan,
  hasDiff,
  downloading,
  embedded = false,
  touchLayout = false,
  showPaneTitle = false,
  toolbarHost,
  recordingAction,
  onDownload,
  onBack,
  onShowDiff,
}: {
  runnerName?: string
  session: SessionSummary | null
  readOnly: boolean
  status: SessionStatus
  turnStatus: TurnStatus | null
  usage: Usage | null
  plan: PlanStep[]
  hasDiff: boolean
  downloading: boolean
  embedded?: boolean
  touchLayout?: boolean
  showPaneTitle?: boolean
  toolbarHost?: HTMLElement | null
  recordingAction?: ReactNode
  onDownload: () => void
  onBack: () => void
  onShowDiff: () => void
}) {
  // The live plan block behaves like a `plan` item for this preference.
  const hidePlan = useDisplayPrefs((state) => state.prefs.hidePlan)
  const runnerId = useRunnerId()
  const sessionMemoCount = useMemoTargetCount(session?.id ? { type: 'session', runnerId, sessionId: session.id } : null)
  const openSessionMemos = () => {
    if (!session?.id) return
    useMemoStore.getState().openTargetSheet(
      { type: 'session', runnerId, sessionId: session.id },
      {
        runnerName,
        sessionTitle: session.title || '会话',
        projectPath: session.cwd || undefined,
        projectName: session.cwd ? session.cwd.split(/[\\/]/).filter(Boolean).pop() : undefined,
      },
      { runnerId, projectPath: session.cwd || undefined, sessionId: session.id },
    )
  }
  const [showSessionInfo, setShowSessionInfo] = useState(false)
  const [settings, setSettings] = useState(false)
  const isBot = /[\\/]bot-workspaces[\\/]/.test(session?.cwd ?? '')
  const rawTitle = session?.title || '会话'
  const title = isBot ? rawTitle.replace(/\s*·\s*对话$/, '') || rawTitle : rawTitle
  const compact = embedded && !touchLayout
  const menuItem = compact ? 'min-h-8' : 'min-h-11'
  const merged = embedded && toolbarHost !== undefined
  const failedTurn = status === 'idle' && turnStatus === 'failed'
  const { label: statusText, tone: statusTone } = readOnly
    ? { label: '只读', tone: 'text-warning' }
    : failedTurn
      ? { label: '本轮失败', tone: 'text-destructive' }
      : !embedded && status === 'idle' && turnStatus === 'completed'
        ? { label: '已完成', tone: 'text-success' }
        : !embedded && status === 'idle' && turnStatus === 'interrupted'
          ? { label: '已中断', tone: 'text-muted-foreground' }
          : STATUS_PRESENTATION[status]
  const sessionInfo = {
    provider: session?.provider,
    usage,
    contextWindow: session?.contextWindow,
    onDownload,
    downloading,
  }
  const statusLine = (
    <div
      className={`flex min-w-0 items-center text-[11px] text-muted-foreground ${embedded ? 'flex-1 gap-1.5' : 'gap-2 px-4'}`}
    >
      <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap ${statusTone}`}>
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full bg-current ${!readOnly && status === 'working' ? 'motion-safe:animate-pulse' : ''}`}
        />
        {statusText}
      </span>
      {session?.cwd && (
        <span className="flex min-w-0 flex-1 items-center gap-1 font-mono" title={isBot ? 'Bot' : session.cwd}>
          <Folder aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.7} />
          <span className="truncate">{isBot ? 'Bot' : shortPath(session.cwd, 2, '')}</span>
        </span>
      )}
    </div>
  )

  const actions = (
    <div className={`ml-auto flex shrink-0 items-center ${embedded ? 'gap-0.5' : 'gap-0'}`}>
      {merged && (readOnly || failedTurn) && (
        <span className={`shrink-0 px-1 text-[10px] ${readOnly ? 'text-warning' : 'text-destructive'}`}>
          {statusText}
        </span>
      )}
      {!embedded && (
        <span role="status" className={'flex items-center gap-1 text-[13px] ' + statusTone}>
          {statusText === '已完成' ? (
            <Check aria-hidden className="size-4" />
          ) : (
            <span
              aria-hidden
              className={
                'size-1.5 rounded-full bg-current ' + (status === 'working' ? 'motion-safe:animate-pulse' : '')
              }
            />
          )}
          {statusText}
        </span>
      )}
      {compact && hasDiff && (
        <Button
          variant="ghost"
          size="icon"
          onClick={onShowDiff}
          className="size-6 shrink-0 rounded-md text-muted-foreground [&_svg]:size-3.5"
          aria-label="查看改动"
        >
          <GitFork aria-hidden="true" strokeWidth={1.8} />
        </Button>
      )}
      {session?.id && (
        <Button
          variant="ghost"
          size="icon"
          onClick={openSessionMemos}
          className={
            compact
              ? 'relative size-6 shrink-0 rounded-md text-muted-foreground [&_svg]:size-3.5'
              : 'tap relative shrink-0 rounded-xl text-muted-foreground [&_svg]:size-5'
          }
          aria-label="会话备忘录"
          title={sessionMemoCount.total > 0 ? `会话备忘录（${sessionMemoCount.total}）` : '会话备忘录'}
        >
          <StickyNote aria-hidden="true" strokeWidth={1.8} />
          {sessionMemoCount.total > 0 && (
            <span aria-hidden="true" className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-amber-400" />
          )}
        </Button>
      )}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={
              compact
                ? 'size-6 shrink-0 rounded-md text-muted-foreground [&_svg]:size-4'
                : 'tap shrink-0 rounded-xl text-muted-foreground [&_svg]:size-5'
            }
            aria-label="更多会话操作"
            title="更多会话操作"
          >
            <Ellipsis aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" collisionPadding={8} className="data-[state=closed]:animate-none!">
          <DropdownMenuItem className={menuItem} onSelect={() => setSettings(true)}>
            <SlidersHorizontal aria-hidden="true" /> 显示设置
          </DropdownMenuItem>
          <DropdownMenuItem className={menuItem} onSelect={() => setShowSessionInfo(true)}>
            <Info aria-hidden="true" /> 会话运行信息
          </DropdownMenuItem>
          {session?.id && (
            <DropdownMenuItem className={menuItem} onSelect={openSessionMemos}>
              <StickyNote aria-hidden="true" /> 会话备忘录
              {sessionMemoCount.total > 0 ? ` (${sessionMemoCount.total})` : ''}
            </DropdownMenuItem>
          )}
          {!compact && hasDiff && (
            <DropdownMenuItem className={menuItem} onSelect={onShowDiff}>
              <GitFork aria-hidden="true" /> 查看改动
            </DropdownMenuItem>
          )}
          {recordingAction}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )

  return (
    <>
      {merged && toolbarHost && createPortal(actions, toolbarHost)}
      {settings && <DisplaySettings onDismiss={() => setSettings(false)} />}
      {showSessionInfo && (
        <Sheet title="会话运行信息" closeLabel="关闭" onClose={() => setShowSessionInfo(false)}>
          <div className="px-4 pb-4">
            <SessionInfoDetails {...sessionInfo} />
          </div>
        </Sheet>
      )}
      {(!merged || (plan.length > 0 && !hidePlan)) && (
        <header
          className={`relative shrink-0 border-b border-border ${embedded ? 'bg-card/40' : 'safe-top bg-background'}`}
        >
          {session && <SessionMark id={session.id} edge="bottom" />}
          {!merged && (
            <div
              className={
                embedded
                  ? 'flex min-h-9 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-0.5'
                  : 'flex items-center gap-1 px-1 py-2.5'
              }
            >
              {!embedded && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={onBack}
                  className="tap shrink-0 rounded-xl text-muted-foreground"
                  aria-label="返回"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    className="size-5"
                  >
                    <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </Button>
              )}

              <div className={`min-w-0 flex-1 ${embedded ? 'flex basis-28 items-center gap-2' : ''}`}>
                {(!embedded || showPaneTitle) && (
                  <div
                    className={`truncate font-semibold text-foreground ${embedded ? 'max-w-[55%] shrink border-r border-border pr-2 text-xs' : 'text-[17px]'}`}
                    title={title}
                  >
                    {title}
                  </div>
                )}
                {embedded ? (
                  statusLine
                ) : (
                  <div title={isBot ? 'Bot' : session?.cwd} className="truncate text-[13px] text-muted-foreground">
                    {[runnerName, isBot ? 'Bot' : session?.cwd?.split(/[\\/]/).filter(Boolean).at(-1) || session?.cwd]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                )}
              </div>
              {actions}
            </div>
          )}

          {plan.length > 0 && !hidePlan && (
            <div className="px-3 py-1.5">
              <PlanCard steps={plan} collapsible compact />
            </div>
          )}
        </header>
      )}
    </>
  )
}
