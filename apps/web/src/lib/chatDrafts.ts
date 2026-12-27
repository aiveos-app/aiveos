import type { ClientMessage } from '@aiveos/protocol'
import type { PreparedImage } from './image'
import { registerLogoutCleanup } from './runtime'

export type ConversationSend = Omit<Extract<ClientMessage, { type: 'conversation.send' }>, 'type'>

const MAX_CHAT_DRAFTS = 50

class BoundedDraftMap<K, V> extends Map<K, V> {
  constructor(private readonly maxSize: number) {
    super()
  }

  override set(key: K, value: V): this {
    if (this.has(key)) this.delete(key)
    super.set(key, value)
    while (this.size > this.maxSize) {
      const oldest = this.keys().next().value
      if (oldest === undefined) break
      this.delete(oldest)
    }
    return this
  }
}

// Session views can be evicted from the cache while a prompt is being edited.
export const chatDrafts: Map<string, { text: string; images: PreparedImage[] }> = new BoundedDraftMap(MAX_CHAT_DRAFTS)
type SendReceipt = Pick<ConversationSend, 'threadId' | 'clientMessageId'>
const pendingConversationSends = new Map<string, ConversationSend>()
const receiptPrefix = 'aiveos.conversation-receipt.'

export function rememberConversationSend(key: string, command: ConversationSend, durable: boolean): void {
  pendingConversationSends.set(key, command)
  if (!durable) return
  const { threadId, clientMessageId } = command
  try {
    sessionStorage.setItem(receiptPrefix + key, JSON.stringify({ threadId, clientMessageId }))
  } catch {
    /* memory fallback */
  }
}

export function pendingConversationSend(key: string): ConversationSend | SendReceipt | undefined {
  const inMemory = pendingConversationSends.get(key)
  if (inMemory) return inMemory
  try {
    const raw = sessionStorage.getItem(receiptPrefix + key)
    if (!raw) return
    const receipt = JSON.parse(raw)
    if (typeof receipt.threadId === 'string' && typeof receipt.clientMessageId === 'string') return receipt
  } catch {
    /* storage may be disabled */
  }
}

export function forgetConversationSend(key: string, clientMessageId: string): void {
  if (pendingConversationSend(key)?.clientMessageId !== clientMessageId) return
  pendingConversationSends.delete(key)
  try {
    sessionStorage.removeItem(receiptPrefix + key)
  } catch {
    /* storage may be disabled */
  }
}

export function clearChatDrafts() {
  chatDrafts.clear()
  pendingConversationSends.clear()
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index)
      if (key?.startsWith(receiptPrefix)) sessionStorage.removeItem(key)
    }
  } catch {
    /* storage may be disabled */
  }
}

registerLogoutCleanup(clearChatDrafts)
