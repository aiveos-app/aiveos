import { createHash } from 'node:crypto'
import type { ContentBlock, SessionUpdate, ToolCallUpdate } from '@agentclientprotocol/sdk'
import type { AgentEvent, AgentInput, AgentItem, TranscriptTurn, TurnStatus } from '@aiveos/protocol'
import { capImages, type ImageStore } from '../images/store.js'
import { PAGE_ITEM_BYTES } from '../providers/page.js'
import { mergeToolCall, toolItem } from './tools.js'

export function promptBlocks(input: AgentInput[], supportsImage: boolean): ContentBlock[] {
  return capImages(input).map((part) => {
    if (part.type === 'text') return part
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i.exec(part.url)
    if (!supportsImage || !match?.[1] || !match[2]) throw new Error('Antigravity 无法接收这张图片。')
    return { type: 'image', mimeType: match[1], data: match[2] }
  })
}

const CONVERSATION_RESOURCE = 'aiveos://conversation/'
const dispatchResource = /^aiveos:\/\/conversation\/(turn|steer)\/([a-zA-Z0-9_-]{1,128})$/
const replayedResource = /^(?:\r?\n)?Content of ([^\s]+?):\r?\n/

export function conversationPromptBlock(
  embedded: boolean,
  dispatchId?: string,
  context?: string,
  steering = false,
): ContentBlock | undefined {
  if (!context && !dispatchId) return undefined
  const uri = CONVERSATION_RESOURCE + (dispatchId ? `${steering ? 'steer' : 'turn'}/${dispatchId}` : 'context')
  const text = context ?? 'AiveOS conversation continuation. Respond to the accompanying user message.'
  return embedded
    ? { type: 'resource', resource: { uri, mimeType: 'text/plain', text } }
    : { type: 'text', text: `\nContent of ${uri}:\n${text}\n` }
}

export const toolItemId = (turnId: string, callId: string) => `${turnId}:tool:${callId}`

/** ACP replays the same update stream on load. Only an active prompt publishes it to the hub. */
export class AgyTranscript {
  readonly turns: TranscriptTurn[] = []
  live = false
  #dispatches = new Map<string, TranscriptTurn>()
  #lastMessage: { type: string; native?: string | null; item: AgentItem } | undefined
  #tools = new Map<string, { index: number; call: ToolCallUpdate }>()

  constructor(
    readonly threadId: string,
    private emit: (event: AgentEvent) => void,
    private images?: ImageStore,
  ) {}

  get turn() {
    return this.turns.at(-1)
  }

  #dispatchTurnId(dispatchId: string) {
    const digest = createHash('sha256').update(dispatchId).digest('base64url')
    return `${this.threadId}:dispatch:${digest}`
  }

  confirmDispatch(dispatchId: string) {
    const turn = this.turn
    if (turn?.id === this.#dispatchTurnId(dispatchId)) this.#dispatches.set(dispatchId, turn)
  }

  dispatchedTurn(dispatchId: string) {
    return this.#dispatches.get(dispatchId)
  }

  begin(dispatchId?: string) {
    this.finish('completed')
    const id = dispatchId ? this.#dispatchTurnId(dispatchId) : `${this.threadId}:turn:${this.turns.length}`
    this.turns.push({ id, items: [], status: 'inProgress', ...(this.live ? { startedAt: Date.now() } : {}) })
    if (this.live) this.emit({ kind: 'turn.started', threadId: this.threadId, turnId: id })
    return id
  }

  #currentTurn() {
    const turn = this.turn
    if (!turn) throw new Error('Antigravity item received without a turn')
    return turn
  }

  #id() {
    const turn = this.#currentTurn()
    return `${turn.id}:${turn.items.length}`
  }

  #item(kind: 'item.started' | 'item.updated' | 'item.completed', item: AgentItem) {
    if (this.live) this.emit({ kind, threadId: this.threadId, turnId: this.#currentTurn().id, item })
  }

  #endMessage() {
    if (this.#lastMessage) this.#item('item.completed', this.#lastMessage.item)
    this.#lastMessage = undefined
  }

  #userBlock(item: Extract<AgentItem, { kind: 'message' }>, block: ContentBlock) {
    if (block.type === 'text') item.text += block.text
    if (block.type === 'image') {
      const token = this.images?.put(`data:${block.mimeType};base64,${block.data}`)
      if (token) {
        item.images ??= []
        item.images.push(token)
      }
    }
  }

  userInput(blocks: ContentBlock[]) {
    this.#endMessage()
    const item: AgentItem = { kind: 'message', role: 'user', id: this.#id(), text: '', at: Date.now() }
    for (const block of blocks) this.#userBlock(item, block)
    this.#currentTurn().items.push(item)
    this.#item('item.completed', item)
  }

  update(update: SessionUpdate) {
    const type = update.sessionUpdate
    if (type === 'user_message_chunk' || type === 'agent_thought_chunk' || type === 'agent_message_chunk') {
      if (this.live && type === 'user_message_chunk') return // Prompt and steer already inserted the user's input.
      if (type === 'user_message_chunk' && this.#replayConversationResource(update.content, update.messageId)) return
      let message = this.#lastMessage
      if (!message || message.type !== type || message.native !== update.messageId) {
        if (!this.turn || (type === 'user_message_chunk' && !this.live)) this.begin()
        this.#endMessage()
        const item: AgentItem =
          type === 'agent_thought_chunk'
            ? { kind: 'reasoning', id: this.#id(), summary: [], content: [] }
            : { kind: 'message', id: this.#id(), role: type === 'user_message_chunk' ? 'user' : 'assistant', text: '' }
        this.#currentTurn().items.push(item)
        message = { type, native: update.messageId, item }
        this.#lastMessage = message
        this.#item('item.started', item)
      }
      const item = message.item
      if (item.kind === 'message' && item.role === 'user') {
        this.#userBlock(item, update.content)
      } else if (update.content.type === 'text') {
        const text = update.content.text
        if (item.kind === 'message') item.text += text
        if (item.kind === 'reasoning') item.content[0] = (item.content[0] ?? '') + text
        if (this.live)
          this.emit({
            kind: 'delta',
            threadId: this.threadId,
            turnId: this.#currentTurn().id,
            itemId: item.id,
            channel: item.kind === 'reasoning' ? 'reasoning' : 'text',
            text,
          })
      }
      return
    }
    if (type !== 'tool_call' && type !== 'tool_call_update') return
    if (!this.turn) this.begin()
    this.#endMessage()
    const turn = this.#currentTurn()
    const existing = this.#tools.get(update.toolCallId)
    const call = mergeToolCall(existing?.call, update)
    const item = toolItem(toolItemId(turn.id, call.toolCallId), call)
    const index = existing?.index ?? turn.items.length
    turn.items[index] = item
    this.#tools.set(call.toolCallId, { index, call })
    this.#item(item.status !== 'running' ? 'item.completed' : existing ? 'item.updated' : 'item.started', item)
  }

  #replayConversationResource(block: ContentBlock, messageId?: string | null) {
    // AGY 1.x replays embedded resources as a separate text chunk containing the URI.
    const uri =
      block.type === 'resource'
        ? block.resource.uri
        : block.type === 'text'
          ? replayedResource.exec(block.text)?.[1]
          : undefined
    if (uri === 'aivememory://context/lessons') return true
    if (!uri?.startsWith(CONVERSATION_RESOURCE)) return false
    const match = dispatchResource.exec(uri)
    if (!match) return uri === `${CONVERSATION_RESOURCE}context`
    const [, kind, dispatchId] = match
    if (kind === 'turn') {
      this.begin(dispatchId)
      this.confirmDispatch(dispatchId)
    } else if (this.turn?.id !== this.#dispatchTurnId(dispatchId)) {
      return true
    }
    this.#endMessage()
    const item: AgentItem = { kind: 'message', id: this.#id(), role: 'user', text: '' }
    this.#currentTurn().items.push(item)
    this.#lastMessage = { type: 'user_message_chunk', native: messageId, item }
    return true
  }

  finish(status: TurnStatus, error?: string) {
    const turn = this.turn
    if (turn?.status !== 'inProgress') return
    this.#endMessage()
    if (status === 'interrupted' || status === 'failed') {
      for (const { index } of this.#tools.values()) {
        const tool = turn.items[index]
        if (!('status' in tool) || tool.status !== 'running') continue
        tool.status = status === 'interrupted' ? 'declined' : 'failed'
        this.#item('item.completed', tool)
      }
    }
    this.#tools.clear()
    if (error) this.error(error)
    turn.status = status
    if (this.live) {
      turn.completedAt = Date.now()
      this.emit({
        kind: 'turn.completed',
        threadId: this.threadId,
        turnId: turn.id,
        status,
        at: turn.completedAt,
        ...(error ? { error: { message: error } } : {}),
      })
    }
  }

  error(message: string) {
    this.#endMessage()
    const item: AgentItem = { kind: 'error', id: this.#id(), message }
    this.#currentTurn().items.push(item)
    this.#item('item.completed', item)
  }

  page(opts: { targetItems?: number; limit?: number; cursor?: string }) {
    let t = this.turns.length - 1
    let end = this.turns[t]?.items.length ?? 0
    if (opts.cursor) {
      const match = /^(.+)\/(\d+)\/(\d+)$/.exec(opts.cursor)
      t = Number(match?.[2])
      end = Number(match?.[3])
      const anchor = this.turns[t]
      if (match?.[1] !== this.threadId || !anchor || !Number.isSafeInteger(end) || end > anchor.items.length)
        throw Object.assign(new Error('invalid Antigravity transcript cursor'), { statusCode: 400 })
    }
    const turns: TranscriptTurn[] = []
    let remaining = opts.targetItems ?? (opts.limit ? Infinity : 60)
    const maxTurns = opts.targetItems ? Infinity : (opts.limit ?? Infinity)
    let bytes = 0
    while (t >= 0 && remaining > 0 && turns.length < maxTurns) {
      const turn = this.turns[t]
      if (!turn) break
      let start = end
      while (start > 0 && remaining > 0) {
        const size = Buffer.byteLength(JSON.stringify(turn.items[start - 1])) + 1
        if (bytes && bytes + size > PAGE_ITEM_BYTES) break
        bytes += size
        start--
        remaining--
      }
      if (start < end || !end)
        turns.unshift({ ...turn, items: turn.items.slice(start, end), ...(start ? { hasEarlierItems: true } : {}) })
      if (start) {
        end = start
        break
      }
      end = this.turns[--t]?.items.length ?? 0
    }
    return { turns, ...(t >= 0 ? { hasMore: true, nextCursor: `${this.threadId}/${t}/${end}` } : {}) }
  }
}
