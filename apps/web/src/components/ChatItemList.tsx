import { memo, useMemo } from 'react'
import type { AgentItem, ConversationAgent } from '@aiveos/protocol'
import { Download, GitFork, StickyNote } from 'lucide-react'
import { useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { ChatStore, TurnTime } from '../lib/store'
import { formatClock } from '../lib/format'
import { conversationTargetLabel } from '../lib/conversation'
import { conversationText } from '../lib/exportMarkdown'
import { isItemHidden, useDisplayPrefs } from '../lib/displayPrefs'
import { collapseUnansweredRetries } from '../lib/retry'
import { groupTaskCalls, type ToolItem } from '../lib/agyToolCards'
import { groupProcessSteps, processGroupSummary } from '../lib/processSteps'
import type { FileRef } from '../lib/fileLink'
import CopyButton from './CopyButton'
import ItemCard, { Collapsible } from './ItemCard'
import { ThinkingIndicator } from './LoadingStates'
import StreamingBlock from './StreamingBlock'

const NO_STREAMS: string[] = []

interface TranscriptAppearance {
  chatStore: ChatStore
  cwd?: string
  desktop?: boolean
  onOpenFile: (ref: FileRef) => void
  onOpenArtifact?: (artifact: { id: string; title: string }) => void
}

const ChatItemList = memo(function ChatItemList({
  items,
  chatStore,
  turnTimes,
  turnTargets,
  cwd,
  running,
  activeTurnId,
  desktop = false,
  onOpenFile,
  onOpenArtifact,
  onDownloadTurn,
  onSaveTurnMemo,
  onForkTurn,
  forking,
}: {
  items: AgentItem[]
  /** When each turn began and ended, keyed by turn id. */
  turnTimes: Record<string, TurnTime>
  turnTargets: Record<string, ConversationAgent>
  /** A turn is still executing; its actions would act on a moving target. */
  running: boolean
  /** Current active turn id when running, used to avoid marking the prior turn in progress before the new turn's first item flushes. */
  activeTurnId?: string | null
  onDownloadTurn: (turnId: string, items: AgentItem[]) => void
  onSaveTurnMemo?: (turnId: string, items: AgentItem[]) => void
  onForkTurn?: (turnId: string) => void
  forking: boolean
} & TranscriptAppearance) {
  const prefs = useDisplayPrefs((state) => state.prefs)
  const canHaveRetries = useMemo(() => items.some((item) => item.kind === 'error'), [items])
  // Grouping changes when a stream first has visible content or completes.
  // Additional tokens affect its row alone.
  const streamingItems = useStore(
    chatStore,
    useShallow((state) =>
      canHaveRetries || prefs.autoCollapse
        ? Object.keys(state.streams).filter((id) => state.streams[id].hasText)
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
      .map((group) => ({
        group,
        visible: group.items.filter(
          (item) => !isItemHidden(item.kind, prefs, item.kind === 'tool' ? item.name : undefined),
        ),
      }))
      .filter((entry) => entry.visible.length > 0)
  }, [items, chatStore, canHaveRetries, streamingItems, prefs])

  const rendered = useMemo(() => {
    const streamingIds = new Set(streamingItems)
    return visibleGroups.map(({ group, visible }, index) => {
      const aggregated = groupTaskCalls(visible)
      const displayItems = aggregated.map(({ item }) => item)
      const taskHistory = new Map(aggregated.map(({ item, taskCalls }) => [item.id, taskCalls]))
      // The last turn is still being written while `running`: offering export
      // or copy there would capture a partial answer, so the actions appear
      // only once it has finished.
      const inProgress =
        running &&
        index === visibleGroups.length - 1 &&
        (!activeTurnId || !group.turnId || group.turnId === activeTurnId)
      const target = turnTargets[group.turnId]
      return (
        <div key={group.items[0]?.id ?? group.turnId}>
          <div className={prefs.autoCollapse ? 'space-y-1.5' : desktop ? 'space-y-2.5' : 'space-y-4'}>
            {(prefs.autoCollapse
              ? groupProcessSteps(displayItems, streamingIds, prefs.foldFailedCommands)
              : displayItems.map((item) => [item])
            ).map((steps) => {
              const cards = steps.map((item) => (
                <TranscriptItem
                  key={taskHistory.get(item.id)?.[0]?.id ?? item.id}
                  item={item}
                  taskCalls={taskHistory.get(item.id)}
                  chatStore={chatStore}
                  cwd={cwd}
                  onOpenFile={onOpenFile}
                  onOpenArtifact={onOpenArtifact}
                  desktop={desktop}
                  autoCollapse={prefs.autoCollapse}
                />
              ))
              if (steps.length === 1) return cards[0]
              return (
                <Collapsible
                  key={steps[0].id}
                  title={processGroupSummary(steps, !desktop)}
                  status="done"
                  desktop={desktop}
                  wrapTitle={!desktop}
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
              target={target}
              onDownload={() => onDownloadTurn(group.turnId, group.items)}
              onSaveMemo={onSaveTurnMemo ? () => onSaveTurnMemo(group.turnId, group.items) : undefined}
              onFork={onForkTurn ? () => onForkTurn(group.turnId) : undefined}
              forkDisabled={forking}
            />
          )}
          {inProgress && (
            <div className="mt-2">
              <ThinkingIndicator
                compact={desktop}
                prefix={target ? conversationTargetLabel(target) : undefined}
                label="正在思考…"
              />
            </div>
          )}
        </div>
      )
    })
  }, [
    visibleGroups,
    chatStore,
    turnTimes,
    turnTargets,
    cwd,
    running,
    activeTurnId,
    onOpenFile,
    onOpenArtifact,
    onDownloadTurn,
    onSaveTurnMemo,
    onForkTurn,
    forking,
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
  taskCalls,
  chatStore,
  cwd,
  desktop,
  autoCollapse,
  onOpenFile,
  onOpenArtifact,
}: { item: AgentItem; taskCalls?: ToolItem[]; autoCollapse: boolean } & TranscriptAppearance) {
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
          taskCalls={taskCalls}
          streamText={reasoningStream || commandStream ? stream?.text : undefined}
          sentAt={isUser ? (item.at ?? null) : null}
          cwd={cwd}
          onOpenFile={onOpenFile}
          onOpenArtifact={onOpenArtifact}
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
  target,
  onDownload,
  onSaveMemo,
  onFork,
  forkDisabled,
}: {
  items: AgentItem[]
  chatStore: ChatStore
  /** When this turn ended; null when the backend did not report it. */
  time: number | null
  target?: ConversationAgent
  onDownload: () => void
  onSaveMemo?: () => void
  onFork?: () => void
  forkDisabled: boolean
}) {
  const button =
    'inline-flex size-7 items-center justify-center rounded-md text-muted-foreground/70 active:bg-secondary'
  return (
    <div className="mt-0.5 flex items-center justify-start gap-0.5">
      {onFork && (
        <button
          type="button"
          onClick={onFork}
          disabled={forkDisabled}
          title="从此处创建分支"
          aria-label="从此处创建分支"
          className={`${button} hover:bg-secondary hover:text-foreground disabled:opacity-50`}
        >
          <GitFork aria-hidden="true" className="size-3.5" strokeWidth={1.7} />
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
      {onSaveMemo && (
        <button
          type="button"
          onClick={onSaveMemo}
          title="存为备忘录"
          aria-label="存为备忘录"
          className={`${button} hover:bg-secondary hover:text-foreground`}
        >
          <StickyNote aria-hidden="true" className="size-3.5" strokeWidth={1.7} />
        </button>
      )}
      {time !== null && (
        <span className="ml-1 text-[11px] leading-none text-muted-foreground/70">{formatClock(time)}</span>
      )}
      {target && (
        <span className="ml-1 text-[11px] leading-none text-muted-foreground">{conversationTargetLabel(target)}</span>
      )}
    </div>
  )
}
