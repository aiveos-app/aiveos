import type { PlanStep, SessionStatus, SessionSummary, TurnStatus, Usage } from '@aiveos/protocol'
import { Ellipsis, Folder, GitFork, Info } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { shortPath } from '../lib/format'
import { useDisplayPrefs } from '../lib/displayPrefs'
import DisplaySettings from './DisplaySettings'
import SessionInfo, { SessionInfoDetails } from './SessionInfo'
import Sheet from './Sheet'
import UsageChip from './UsageChip'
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
  onDownload,
  onBack,
  onShowDiff,
}: {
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
  onDownload: () => void
  onBack: () => void
  onShowDiff: () => void
}) {
  // The live plan block behaves like a `plan` item for this preference.
  const hidePlan = useDisplayPrefs((state) => state.prefs.hidePlan)
  const [showSessionInfo, setShowSessionInfo] = useState(false)
  const title = session?.title || '会话'
  const compact = embedded && !touchLayout
  const merged = embedded && toolbarHost !== undefined
  const failedTurn = status === 'idle' && turnStatus === 'failed'
  const { label: statusText, tone: statusTone } = readOnly
    ? { label: '只读', tone: 'text-warning' }
    : failedTurn
      ? { label: '本轮失败', tone: 'text-destructive' }
      : STATUS_PRESENTATION[status]
  const sessionInfo = { provider: session?.provider, onDownload, downloading }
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
        <span className="flex min-w-0 flex-1 items-center gap-1 font-mono" title={session.cwd}>
          <Folder aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.7} />
          <span className="truncate">{shortPath(session.cwd, 2, '')}</span>
        </span>
      )}
      {!embedded && <UsageChip usage={usage} contextWindow={session?.contextWindow} provider={session?.provider} />}
    </div>
  )

  const actions = (
    <div className={`ml-auto flex shrink-0 items-center ${embedded ? 'gap-0.5' : 'gap-0'}`}>
      {merged && (readOnly || failedTurn) && (
        <span className={`shrink-0 px-1 text-[10px] ${readOnly ? 'text-warning' : 'text-destructive'}`}>
          {statusText}
        </span>
      )}
      {embedded && (
        <UsageChip compact usage={usage} contextWindow={session?.contextWindow} provider={session?.provider} />
      )}
      <DisplaySettings compact={compact} />
      {compact ? (
        <>
          <SessionInfo {...sessionInfo} />
          {hasDiff && (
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
        </>
      ) : (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="tap shrink-0 rounded-xl text-muted-foreground"
              aria-label="更多会话操作"
            >
              <Ellipsis aria-hidden="true" className="size-5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" collisionPadding={8}>
            <DropdownMenuItem onSelect={() => setShowSessionInfo(true)} className="min-h-11">
              <Info aria-hidden="true" /> 会话运行信息
            </DropdownMenuItem>
            {hasDiff && (
              <DropdownMenuItem onSelect={onShowDiff} className="min-h-11">
                <GitFork aria-hidden="true" /> 查看改动
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )

  return (
    <>
      {merged && toolbarHost && createPortal(actions, toolbarHost)}
      {showSessionInfo && (
        <Sheet title="会话运行信息" closeLabel="关闭" onClose={() => setShowSessionInfo(false)}>
          <div className="px-4 pb-4">
            <SessionInfoDetails {...sessionInfo} />
          </div>
        </Sheet>
      )}
      {(!merged || (plan.length > 0 && !hidePlan)) && (
        <header
          className={`shrink-0 border-b border-border ${embedded ? 'bg-card/40' : 'safe-top bg-card/90 backdrop-blur-md'}`}
        >
          {!merged && (
            <div
              className={
                embedded
                  ? 'flex min-h-9 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-0.5'
                  : 'flex items-center gap-1 px-2 pt-1'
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
                    className={`truncate font-semibold text-foreground ${embedded ? 'max-w-[55%] shrink border-r border-border pr-2 text-xs' : 'text-[15px]'}`}
                    title={title}
                  >
                    {title}
                  </div>
                )}
                {embedded && statusLine}
              </div>
              {actions}
            </div>
          )}
          {!embedded && <div className="min-h-7 pb-1">{statusLine}</div>}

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
