import type {
  AgentEvent,
  AgentItem,
  ConversationAgent,
  PlanStep,
  SessionStatus,
  TurnStatus,
  Usage,
} from '@aiveos/protocol'

export interface Stream {
  text: string
  channel: 'text' | 'reasoning' | 'commandOutput'
  /** Set once any non-whitespace char arrives so selectors avoid scanning 200 KB strings. */
  hasText: boolean
}

/**
 * When a turn ended, for the clock beside the download action.
 *
 * Only the end lives here. A user message's time belongs to the message
 * itself (`message.at`), because an interjection or a queued push is sent long
 * after the turn began; nothing may borrow the turn's start. Absent means the
 * screen shows no time rather than a guessed one.
 */
export interface TurnTime {
  completedAt?: number
}

export type LiveTurn = { turnId: string | null; turnStatus: TurnStatus | null }

export interface ChatState {
  threadId: string | null
  /** Ordered items. Replaced only when membership or content changes. */
  items: AgentItem[]
  /** Live delta buffers keyed by item id. Replaced on each animation frame. */
  streams: Record<string, Stream>
  status: SessionStatus
  turnId: string | null
  turnStatus: TurnStatus | null
  retryNotice: Extract<AgentEvent, { kind: 'error' }> | null
  plan: PlanStep[]
  diff: string
  /**
   * The newest usage report for this session, or null before one arrives.
   *
   * Latest-only, not accumulated: the providers report different things (see
   * `Usage` in the protocol) and adding them up here would mean inventing a
   * number neither backend stands behind. It is also why `reset` clears it —
   * a session's context figure belongs to that session.
   */
  usage: Usage | null
  /**
   * The backend's slash commands for this session, or empty for a backend that
   * has none (Codex) or a session that has not run its first turn yet (Claude).
   *
   * Empty means "no menu", never "still loading": the composer must not show a
   * spinner or an error for it, only nothing.
   */
  commands: string[]
  /**
   * When each turn ended, keyed by turn id.
   *
   * Its own map rather than a field on the items: the transcript flattens turns
   * away, and the end belongs to the group — the actions row under the turn.
   */
  turnTimes: Record<string, TurnTime>
  turnTargets: Record<string, ConversationAgent>
  /** Bumped when `streams` changed, so effects can react without deep compare. */
  streamVersion: number

  reset: (threadId: string) => void
  setVisible: (visible: boolean) => void
  indexTurns: (
    threadId: string,
    turns: { id: string; items: { id: string }[]; provider?: string; model?: string | null }[],
  ) => void
  turnIdOfItem: (itemId: string) => string | undefined
  applyEvent: (event: AgentEvent) => void
  loadTranscript: (threadId: string, items: AgentItem[], live?: LiveTurn) => void
  mergeTurnTimes: (threadId: string, turns: { id: string; completedAt?: number | null }[]) => void
  prependTranscriptItems: (threadId: string, items: AgentItem[]) => number
  resyncTranscript: (threadId: string, items: AgentItem[], live?: LiveTurn, obsolete?: ReadonlySet<string>) => void
}
