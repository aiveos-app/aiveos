import { memo, useMemo } from 'react'
import type { AgentItem } from '@aiveos/protocol'
import { Download, GitFork, LoaderCircle } from 'lucide-react'
import { useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { ChatStore, TurnTime } from '../lib/store'
import { formatClock } from '../lib/format'
import { conversationText } from '../lib/exportMarkdown'
import { isItemHidden, useDisplayPrefs } from '../lib/displayPrefs'
import { collapseUnansweredRetries } from '../lib/retry'
import { groupProcessSteps, processGroupSummary, stepStatus } from '../lib/processSteps'
import type { FileRef } from '../lib/fileLink'
import CopyButton from './CopyButton'
import ItemCard, { Collapsible } from './ItemCard'
import StreamingBlock from './StreamingBlock'

const NO_STREAMS: string[] = []

interface TranscriptAppearance {
  chatStore: ChatStore
  cwd?: string
  desktop?: boolean
  onOpenFile: (ref: FileRef) => void
}

const ChatItemList = memo(function ChatItemList({
  items,
  chatStore,
  turnTimes,
  cwd,
  running,
  desktop = false,
  onOpenFile,
  onDownloadTurn,
  onForkTurn,
  forkTurnId,
  forking,
  forkError,
}: {
  items: AgentItem[]
  /** When each turn began and ended, keyed by turn id. */
  turnTimes: Record<string, TurnTime>
  /** A turn is still executing; its actions would act on a moving target. */
  running: boolean
  onDownloadTurn: (turnId: string, items: AgentItem[]) => void
  onForkTurn?: (turnId: string) => void
  forkTurnId?: string
  forking: boolean
  forkError: string | null
} & TranscriptAppearance) {
  const prefs = useDisplayPrefs((state) => state.prefs)
  const canHaveRetries = useMemo(() => items.some((item) => item.kind === 'error'), [items])
  // Grouping changes when a stream first has visible content or completes.
  // Additional tokens affect its row alone.
  const streamingItems = useStore(
    chatStore,
    useShallow((state) =>
      canHaveRetries || prefs.autoCollapse
        ? Object.keys(state.streams).filter((id) => state.streams[id].text.trim())
        : NO_STREAMS,
    ),
  )

  const visibleGroups = useMemo(() => {
    const groups: { turnId: string; items: AgentItem[] }[] = []
    const hasStreamedReply = new Set(streamingItems)
    const { turnIdOfItem } = chatStore.getState()
    const displayItems = canHaveRetries ? collapseUnansweredRetries(items, (id) => hasStreamedReply.has(id)) : items
    for (const item of displayItems) {
      const last = groups.at(-1)
      const turnId = turnIdOfItem(item.id) ?? last?.turnId ?? ''
      if (last && last.turnId === turnId) last.items.push(item)
      else groups.push({ turnId, items: [item] })
    }

    // Display preferences hide cards but not data: the actions below keep the
    // full turn, so an export or copy is unaffected by what is on screen.
    return groups
      .map((group) => ({ group, visible: group.items.filter((item) => !isItemHidden(item.kind, prefs)) }))
      .filter((entry) => entry.visible.length > 0)
  }, [items, chatStore, canHaveRetries, streamingItems, prefs])

  const rendered = useMemo(() => {
    const streamingIds = new Set(streamingItems)
    return visibleGroups.map(({ group, visible }, index) => {
      // The last turn is still being written while `running`: offering export
      // or copy there would capture a partial answer, so the actions appear
      // only once it has finished.
      const inProgress = running && index === visibleGroups.length - 1
      return (
        <div key={group.items[0]?.id ?? group.turnId}>
          <div className={prefs.autoCollapse ? 'space-y-1.5' : desktop ? 'space-y-2.5' : 'space-y-4'}>
            {(prefs.autoCollapse
              ? groupProcessSteps(visible, streamingIds, prefs.foldFailedCommands)
              : visible.map((item) => [item])
            ).map((steps) => {
              const cards = steps.map((item) => (
                <TranscriptItem
                  key={item.id}
                  item={item}
                  chatStore={chatStore}
                  cwd={cwd}
                  onOpenFile={onOpenFile}
                  desktop={desktop}
                  autoCollapse={prefs.autoCollapse}
                />
              ))
              if (steps.length === 1) return cards[0]
              const failedCommands = steps.filter(
                (item) => item.kind === 'command' && stepStatus(item) === 'failed',
              ).length
              return (
                <Collapsible
                  key={steps[0].id}
                  title={processGroupSummary(steps)}
                  status="done"
                  meta={failedCommands ? `${failedCommands} 条命令失败` : undefined}
                  desktop={desktop}
                  autoCollapse
                >
                  <div className="space-y-1 p-2">{cards}</div>
                </Collapsible>
              )
            })}
          </div>
          {group.turnId && !inProgress && (
            // After the turn's last card, not above it: the export belongs to
            // the answer that just ended, and the top of a turn is where the
            // reading starts.
            <TurnActions
              items={group.items}
              chatStore={chatStore}
              time={turnTimes[group.turnId]?.completedAt ?? null}
              onDownload={() => onDownloadTurn(group.turnId, group.items)}
              onFork={onForkTurn ? () => onForkTurn(group.turnId) : undefined}
              forkPending={forking && forkTurnId === group.turnId}
              forkDisabled={forking}
              forkError={forkTurnId === group.turnId ? forkError : null}
            />
          )}
        </div>
      )
    })
  }, [
    visibleGroups,
    chatStore,
    turnTimes,
    cwd,
    running,
    onOpenFile,
    onDownloadTurn,
    onForkTurn,
    forkTurnId,
    forking,
    forkError,
    desktop,
    prefs.autoCollapse,
    prefs.foldFailedCommands,
    streamingItems,
  ])

  return <div className={desktop ? 'space-y-6 pb-3' : 'space-y-4 pb-4'}>{rendered}</div>
})

export default ChatItemList

const TranscriptItem = memo(function TranscriptItem({
  item,
  chatStore,
  cwd,
  desktop,
  autoCollapse,
  onOpenFile,
}: { item: AgentItem; autoCollapse: boolean } & TranscriptAppearance) {
  const stream = useStore(chatStore, (state) => state.streams[item.id])
  const reasoningStream = item.kind === 'reasoning' && stream?.channel === 'reasoning'
  const commandStream = autoCollapse && item.kind === 'command' && stream?.channel === 'commandOutput'
  const isEmptyMessage = item.kind === 'message' && item.text.length === 0
  const isUser = item.kind === 'message' && item.role === 'user'
  return (
    <div>
      {(!stream || !isEmptyMessage) && (
        <ItemCard
          item={item}
          streamText={reasoningStream || commandStream ? stream?.text : undefined}
          sentAt={isUser ? (item.at ?? null) : null}
          cwd={cwd}
          onOpenFile={onOpenFile}
          desktop={desktop}
          autoCollapse={autoCollapse}
        />
      )}
      {stream && !reasoningStream && !commandStream && !isUser && (
        <StreamingBlock stream={stream} cwd={cwd} onOpenFile={onOpenFile} />
      )}
    </div>
  )
})

/**
 * Copy the dialogue of one turn, and export the whole turn.
 *
 * Read the delta buffers at click time so this row stays outside the live stream.
 */
function TurnActions({
  items,
  chatStore,
  time,
  onDownload,
  onFork,
  forkPending,
  forkDisabled,
  forkError,
}: {
  items: AgentItem[]
  chatStore: ChatStore
  /** When this turn ended; null when the backend did not report it. */
  time: number | null
  onDownload: () => void
  onFork?: () => void
  forkPending: boolean
  forkDisabled: boolean
  forkError: string | null
}) {
  const button =
    'inline-flex size-7 items-center justify-center rounded-md text-muted-foreground/70 active:bg-secondary'
  return (
    <div className="mt-0.5 flex flex-wrap items-center justify-start gap-0.5">
      {onFork && (
        <button
          type="button"
          onClick={onFork}
          disabled={forkDisabled}
          title={forkPending ? '正在创建分支…' : '从此处创建分支'}
          aria-label={forkPending ? '正在创建分支…' : '从此处创建分支'}
          className={`${button} hover:bg-secondary hover:text-foreground disabled:opacity-50`}
        >
          {forkPending ? (
            <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" strokeWidth={1.7} />
          ) : (
            <GitFork aria-hidden="true" className="size-3.5" strokeWidth={1.7} />
          )}
        </button>
      )}
      <CopyButton
        // Only messages: reasoning, commands, tool calls and diffs are
        // deliberately left out of what lands on the clipboard.
        getText={() => conversationText(items, chatStore.getState().streams)}
        label="复制本轮对话"
        className={button}
      />
      <button
        type="button"
        onClick={onDownload}
        title="下载本轮 Markdown"
        aria-label="下载本轮 Markdown"
        className={button}
      >
        <Download aria-hidden="true" className="size-3.5" strokeWidth={1.7} />
      </button>
      {time !== null && (
        <span className="ml-1 text-[11px] leading-none text-muted-foreground/70">{formatClock(time)}</span>
      )}
      {forkError && (
        <p role="alert" className="basis-full px-1 text-xs text-destructive">
          创建分支失败：{forkError}
        </p>
      )}
    </div>
  )
}
