import type { AgentInput, ConversationOperationSummary } from '@aiveos/protocol'

export function agentLabel(provider: string): string {
  switch (provider) {
    case 'claude':
      return 'Claude Code'
    case 'codex':
      return 'Codex'
    case 'opencode':
      return 'OpenCode'
    case 'antigravity':
      return 'Antigravity'
    default:
      return provider
  }
}

export function conversationTargetLabel(target: { provider: string; model?: string | null }): string {
  return [agentLabel(target.provider), target.model].filter(Boolean).join(' · ')
}

export function conversationMessageId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function sameConversationInput(left: AgentInput[], right: AgentInput[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index]
      return item.type === 'text'
        ? other.type === 'text' && item.text === other.text
        : other.type === 'image' && item.url === other.url
    })
  )
}

export function updateConversationOperations(
  current: ConversationOperationSummary[],
  operation: ConversationOperationSummary,
): ConversationOperationSummary[] {
  const index = current.findIndex(({ id }) => id === operation.id)
  if (operation.status === 'completed' || operation.status === 'cancelled') {
    return index === -1 ? current : current.filter(({ id }) => id !== operation.id)
  }
  if (index === -1) {
    const position = operation.queuePosition
    const following = position === undefined ? -1 : current.findIndex((item) => (item.queuePosition ?? -1) > position)
    if (following === -1) return [...current, operation]
    return [...current.slice(0, following), operation, ...current.slice(following)]
  }
  return current.map((item, position) => (position === index ? operation : item))
}
