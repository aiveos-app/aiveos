import type { ClientMessage, SessionColor, SessionFavorite, SessionFavoriteInput } from '@aiveos/protocol'
import { useColors } from '../sessionColors'
import { receiveFavorite, useSessionFavorites } from '../sessionFavorites'
import { applyLocalClearAllUnread, receiveSessionUnread } from '../sessionUnread'

export interface SessionActionTransport {
  readonly scope: string
  isOpen(): boolean
  sendCommand(message: ClientMessage): Promise<unknown>
}

/** Fire-and-forget, but awaits the server's ack so callers see errors. */
export async function setSessionColorAction(
  transport: SessionActionTransport,
  threadId: string,
  color: SessionColor | null,
): Promise<void> {
  const key = JSON.stringify([transport.scope, threadId])
  if (useColors.getState().pending.has(key)) return
  useColors.setState(({ pending }) => ({ pending: new Map(pending).set(key, color), error: undefined }))
  try {
    await transport.sendCommand({ type: 'session.color', threadId, color })
  } catch {
    useColors.setState({ error: '会话颜色保存失败，请检查 Runner 连接和版本后重试。' })
  } finally {
    useColors.setState(({ pending }) => {
      const next = new Map(pending)
      next.delete(key)
      return { pending: next }
    })
  }
}

export async function setSessionFavoriteAction(
  transport: SessionActionTransport,
  threadId: string,
  favorite: SessionFavoriteInput | null,
): Promise<boolean> {
  const key = JSON.stringify([transport.scope, threadId])
  if (useSessionFavorites.getState().pending.has(key)) return false
  const optimistic: SessionFavorite | null = favorite ? { ...favorite, id: threadId, favoritedAt: Date.now() } : null
  useSessionFavorites.setState(({ pending }) => ({
    pending: new Map(pending).set(key, optimistic),
    error: undefined,
  }))
  try {
    const saved = (await transport.sendCommand({ type: 'session.favorite', threadId, favorite })) as
      | SessionFavorite
      | null
      | undefined
    receiveFavorite(transport.scope, threadId, favorite ? (saved ?? optimistic) : null)
    return true
  } catch {
    useSessionFavorites.setState({ error: '收藏保存失败，请检查执行机连接和版本后重试。' })
    return false
  } finally {
    useSessionFavorites.setState(({ pending }) => {
      const next = new Map(pending)
      next.delete(key)
      return { pending: next }
    })
  }
}

export async function setSessionUnreadAction(
  transport: SessionActionTransport,
  threadId: string,
  unread: boolean,
  opts?: { manual?: boolean },
): Promise<void> {
  if (!threadId) return
  receiveSessionUnread(transport.scope, threadId, unread, { manual: opts?.manual })
  if (!transport.isOpen()) return
  try {
    await transport.sendCommand({ type: 'session.unread', threadId, unread })
  } catch {
    /* ignore older runners or transient disconnects; next hello resyncs */
  }
}

export async function clearAllSessionUnreadAction(
  transport: SessionActionTransport,
  threadIds?: string[],
): Promise<void> {
  applyLocalClearAllUnread(transport.scope, threadIds)
  if (!transport.isOpen()) return
  try {
    await transport.sendCommand({
      type: 'session.unread.clearAll',
      ...(Array.isArray(threadIds) ? { threadIds } : {}),
    })
  } catch {
    /* ignore older runners or transient disconnects; next hello resyncs */
  }
}
