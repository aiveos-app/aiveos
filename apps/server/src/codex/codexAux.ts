import type { BackgroundTerminalInfo } from '@aiveos/protocol'
import type { CodexContext } from './codexHelpers.js'

export async function listCodexBackgroundTerminals(
  ctx: CodexContext,
  threadId: string,
): Promise<BackgroundTerminalInfo[]> {
  if (!ctx.ready()) return []
  try {
    const response = (await ctx.threadRpc(threadId, 'thread/backgroundTerminals/list', {})) as {
      data?: Array<{
        itemId?: string
        processId?: string
        command?: string
        cwd?: string | null
        osPid?: number | null
        cpuPercent?: number | null
        rssKb?: number | bigint | null
      }>
    }
    return (response?.data ?? [])
      .filter((entry) => typeof entry?.processId === 'string' && entry.processId.length > 0)
      .map((entry) => ({
        itemId: String(entry.itemId ?? entry.processId),
        processId: String(entry.processId),
        command: String(entry.command ?? ''),
        cwd: typeof entry.cwd === 'string' ? entry.cwd : null,
        osPid: typeof entry.osPid === 'number' ? entry.osPid : null,
        cpuPercent: typeof entry.cpuPercent === 'number' ? entry.cpuPercent : null,
        rssKb:
          typeof entry.rssKb === 'number' ? entry.rssKb : typeof entry.rssKb === 'bigint' ? Number(entry.rssKb) : null,
      }))
  } catch {
    return []
  }
}

export async function terminateCodexBackgroundTerminal(
  ctx: CodexContext,
  threadId: string,
  processId: string,
): Promise<{ terminated: boolean }> {
  if (!ctx.ready()) return { terminated: false }
  const response = (await ctx.threadRpc(threadId, 'thread/backgroundTerminals/terminate', {
    processId,
  })) as { terminated?: boolean }
  return { terminated: Boolean(response?.terminated) }
}
