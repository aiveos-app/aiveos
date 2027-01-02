import type { PlanStep, SessionStatus, SessionSummary, TurnStatus, Usage } from '@aiveos/protocol'
import {
  Check,
  ChevronDown,
  ChevronLeft,
  Ellipsis,
  Folder,
  FolderOpen,
  GitBranch,
  GitFork,
  Info,
  NotebookPen,
  SlidersHorizontal,
} from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDisplayPrefs } from '../lib/displayPrefs'
import { shortPath } from '../lib/format'
import { useMemoTargetCount } from '../lib/memos'
import { useRunnerId } from '../lib/runnerScope'
import ChatSessionHubSheet from './ChatSessionHubSheet'
import DisplaySettings from './DisplaySettings'
import { useOpenSessionMemos } from './memos/useOpenSessionMemos'
import PlanCard from './PlanCard'
import ProviderIcon from './ProviderIcon'
import { SessionMark } from './SessionColors'
import SessionInfoDetails from './SessionInfo'
import Sheet from './Sheet'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

const COMPLETED_TOAST_MS = 3500

const STATUS_PRESENTATION: Record<SessionStatus, { label: string; tone: string; pill: string; dot: string }> = {
  idle: {
    label: '空闲',
    tone: 'text-muted-foreground',
    pill: 'bg-secondary/80 text-muted-foreground',
    dot: 'bg-muted-foreground',
  },
  working: { label: '执行中', tone: 'text-success', pill: 'bg-success/12 text-success', dot: 'bg-success' },
  waitingApproval: { label: '等待授权', tone: 'text-warning', pill: 'bg-warning/15 text-warning', dot: 'bg-warning' },
  waitingInput: { label: '等待输入', tone: 'text-warning', pill: 'bg-warning/15 text-warning', dot: 'bg-warning' },
  error: { label: '出错', tone: 'text-destructive', pill: 'bg-destructive/15 text-destructive', dot: 'bg-destructive' },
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
  onOpenProjectArea,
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
  onOpenProjectArea?: (cwd: string, area: 'files' | 'git') => void
}) {
  // The live plan block behaves like a `plan` item for this preference.
  const hidePlan = useDisplayPrefs((state) => state.prefs.hidePlan)
  const runnerId = useRunnerId()
  const sessionMemoCount = useMemoTargetCount(session?.id ? { type: 'session', runnerId, sessionId: session.id } : null)
  const openSessionMemos = useOpenSessionMemos(session, runnerId, runnerName)
  const [showSessionInfo, setShowSessionInfo] = useState(false)
  const [settings, setSettings] = useState(false)

  const isBot = /[\\/]bot-workspaces[\\/]/.test(session?.cwd ?? '')
  const projectCwd = !embedded && !isBot ? session?.cwd : undefined
  const rawTitle = session?.title || '会话'
  const title = isBot ? rawTitle.replace(/\s*·\s*对话$/, '') || rawTitle : rawTitle
  const compact = embedded && !touchLayout
  const menuItem = compact ? 'min-h-8' : 'min-h-11 rounded-lg'
  const merged = embedded && toolbarHost !== undefined
  const failedTurn = status === 'idle' && turnStatus === 'failed'
  const isCompletedIdle = !embedded && !readOnly && status === 'idle' && turnStatus === 'completed'

  // On mobile, "已完成" surfaces briefly for confirmation then yields space back to the title.
  const completedKey = isCompletedIdle ? (session?.id ?? 'completed') : null
  const [dismissedCompletedKey, setDismissedCompletedKey] = useState<string | null>(null)
  useEffect(() => {
    if (!completedKey) {
      setDismissedCompletedKey(null)
      return
    }
    const timer = window.setTimeout(() => setDismissedCompletedKey(completedKey), COMPLETED_TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [completedKey])
  const completedVisible = completedKey !== null && dismissedCompletedKey !== completedKey

  const statusMeta = readOnly
    ? { label: '只读', tone: 'text-warning', pill: 'bg-warning/15 text-warning', dot: 'bg-warning' }
    : failedTurn
      ? {
          label: '本轮失败',
          tone: 'text-destructive',
          pill: 'bg-destructive/15 text-destructive',
          dot: 'bg-destructive',
        }
      : isCompletedIdle
        ? { label: '已完成', tone: 'text-success', pill: 'bg-success/12 text-success', dot: 'bg-success' }
        : !embedded && status === 'idle' && turnStatus === 'interrupted'
          ? {
              label: '已中断',
              tone: 'text-muted-foreground',
              pill: 'bg-secondary/80 text-muted-foreground',
              dot: 'bg-muted-foreground',
            }
          : STATUS_PRESENTATION[status]

  const { label: statusText, tone: statusTone, pill: statusPill, dot: statusDot } = statusMeta
  const showMobileStatusPill =
    !embedded &&
    (readOnly ||
      failedTurn ||
      status !== 'idle' ||
      turnStatus === 'interrupted' ||
      (isCompletedIdle && completedVisible))

  const contextWindow = usage?.contextWindow ?? session?.contextWindow
  const contextPercent =
    !embedded && usage && contextWindow ? Math.min(100, Math.round((usage.promptTokens / contextWindow) * 100)) : null

  const subtitleText = [runnerName, isBot ? 'Bot' : session?.cwd?.split(/[\\/]/).filter(Boolean).at(-1) || session?.cwd]
    .filter(Boolean)
    .join(' · ')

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
    <div className={`ml-auto flex shrink-0 items-center ${embedded ? 'gap-0.5' : 'gap-1'}`}>
      {merged && (readOnly || failedTurn) && (
        <span className={`shrink-0 px-1 text-[10px] ${readOnly ? 'text-warning' : 'text-destructive'}`}>
          {statusText}
        </span>
      )}
      {showMobileStatusPill && (
        <span
          role="status"
          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-opacity duration-200 ${statusPill}`}
        >
          {statusText === '已完成' ? (
            <Check aria-hidden="true" className="size-3" strokeWidth={2.4} />
          ) : (
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full ${statusDot} ${!readOnly && status === 'working' ? 'motion-safe:animate-pulse' : ''}`}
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
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={
              compact
                ? 'size-6 shrink-0 rounded-md text-muted-foreground [&_svg]:size-4'
                : 'tap relative size-10 shrink-0 rounded-xl text-muted-foreground hover:text-foreground active:bg-secondary/70 [&_svg]:size-5'
            }
            aria-label="更多会话操作"
            title="更多会话操作"
          >
            <Ellipsis aria-hidden="true" />
            {!embedded && hasDiff && (
              <span
                aria-hidden="true"
                className="absolute top-2 right-2 size-1.5 rounded-full bg-success ring-2 ring-background"
              />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          collisionPadding={8}
          className="min-w-44 rounded-xl data-[state=closed]:animate-none!"
        >
          {projectCwd && onOpenProjectArea && (
            <>
              <DropdownMenuItem className={menuItem} onSelect={() => onOpenProjectArea(projectCwd, 'files')}>
                <FolderOpen aria-hidden="true" /> 项目文件
              </DropdownMenuItem>
              <DropdownMenuItem className={menuItem} onSelect={() => onOpenProjectArea(projectCwd, 'git')}>
                <GitBranch aria-hidden="true" /> 项目 Git
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem className={menuItem} onSelect={() => setSettings(true)}>
            <SlidersHorizontal aria-hidden="true" /> 显示设置
          </DropdownMenuItem>
          <DropdownMenuItem className={menuItem} onSelect={() => setShowSessionInfo(true)}>
            <Info aria-hidden="true" /> 会话运行信息
          </DropdownMenuItem>
          {session?.id && (
            <DropdownMenuItem className={menuItem} onSelect={openSessionMemos}>
              <NotebookPen aria-hidden="true" /> 会话备忘录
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
      {showSessionInfo &&
        (embedded ? (
          <Sheet title="会话运行信息" closeLabel="关闭" onClose={() => setShowSessionInfo(false)}>
            <div className="px-4 pb-4">
              <SessionInfoDetails {...sessionInfo} />
            </div>
          </Sheet>
        ) : (
          <ChatSessionHubSheet
            session={session}
            title={title}
            isBot={isBot}
            statusText={statusText}
            statusPillClass={statusPill}
            statusDotClass={statusDot}
            statusPulse={!readOnly && status === 'working'}
            usage={usage}
            hasDiff={hasDiff}
            memoCount={sessionMemoCount.total}
            downloading={downloading}
            projectCwd={projectCwd}
            onClose={() => setShowSessionInfo(false)}
            onDownload={onDownload}
            onShowDiff={onShowDiff}
            onOpenSettings={() => setSettings(true)}
            onOpenMemos={openSessionMemos}
            onOpenProjectArea={onOpenProjectArea}
          />
        ))}
      {(!merged || (plan.length > 0 && !hidePlan)) && (
        <header
          className={`relative shrink-0 border-b ${
            embedded ? 'border-border bg-card/40' : 'safe-top border-border/75 bg-background/92 backdrop-blur-2xl'
          }`}
        >
          {session && <SessionMark id={session.id} edge="bottom" />}
          {!merged && (
            <div
              className={
                embedded
                  ? 'flex min-h-9 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-0.5'
                  : 'flex min-h-13 items-center gap-1 px-1.5 py-1.5'
              }
            >
              {!embedded && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={onBack}
                  className="tap size-10 shrink-0 rounded-xl text-muted-foreground transition-[transform,background-color,color] hover:text-foreground active:scale-90 active:bg-secondary/70"
                  aria-label="返回"
                >
                  <ChevronLeft aria-hidden="true" className="size-5" strokeWidth={2.1} />
                </Button>
              )}

              {embedded ? (
                <div className="flex min-w-0 flex-1 basis-28 items-center gap-2">
                  {showPaneTitle && (
                    <div
                      className="max-w-[55%] shrink truncate border-r border-border pr-2 text-xs font-semibold text-foreground"
                      title={title}
                    >
                      {title}
                    </div>
                  )}
                  {statusLine}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowSessionInfo(true)}
                  className="min-w-0 flex-1 rounded-xl px-1.5 py-1 text-left transition-colors active:bg-secondary/60 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <div
                    className="truncate text-[15.5px] font-semibold leading-5 tracking-tight text-foreground"
                    title={title}
                  >
                    {title}
                  </div>
                  {subtitleText && (
                    <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[11.5px] leading-4 text-muted-foreground/85">
                      {session?.provider && (
                        <ProviderIcon provider={session.provider} className="size-3 shrink-0 opacity-90" />
                      )}
                      <span title={isBot ? 'Bot' : session?.cwd} className="min-w-0 truncate">
                        {subtitleText}
                      </span>
                      <ChevronDown aria-hidden="true" className="size-3 shrink-0 opacity-50" />
                    </div>
                  )}
                </button>
              )}
              {actions}
            </div>
          )}

          {plan.length > 0 && !hidePlan && (
            <div className="px-3 pb-2">
              <PlanCard steps={plan} collapsible compact />
            </div>
          )}

          {/* Subtle bottom edge context-window hairline on mobile */}
          {contextPercent !== null && contextPercent > 0 && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] bg-transparent"
            >
              <div
                className={`h-full transition-[width] duration-500 ${
                  contextPercent >= 90
                    ? 'bg-destructive/80'
                    : contextPercent >= 75
                      ? 'bg-warning/75'
                      : 'bg-foreground/22'
                }`}
                style={{ width: `${contextPercent}%` }}
              />
            </div>
          )}
        </header>
      )}
    </>
  )
}
