import type { AgentEvent, WebPushNotificationPayload } from '@aiveos/protocol'
import { emitRunnerNotify } from './runnerNotifyBus.js'

const MAX_TRACKED_THREADS = 500

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key)
  if (map.size >= MAX_TRACKED_THREADS) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
}

/**
 * Tracks session titles and turn durations with bounded memory, emitting
 * normalized runner notification payloads on approval/completion/error events.
 */
export class HubNotifyTracker {
  #titles = new Map<string, string>()
  #turnStarts = new Map<string, number>()

  observe(event: AgentEvent): void {
    if (event.kind === 'thread.title' && event.title) {
      setBounded(this.#titles, event.threadId, event.title)
      return
    }

    if (event.kind === 'turn.started') {
      setBounded(this.#turnStarts, event.threadId, Date.now())
      return
    }

    if (event.kind === 'approval.requested') {
      const sessionTitle = this.#titles.get(event.approval.threadId)
      const isInput = event.approval.type === 'userInput'
      this.#emit({
        kind: 'approval',
        title: sessionTitle
          ? `${sessionTitle} · ${isInput ? '等待回复' : '等待审批'}`
          : isInput
            ? '等待你的回复'
            : '等待审批确认',
        body:
          event.approval.title || event.approval.reason || (isInput ? 'Agent 提出了问题等待回答' : '有操作需要你确认'),
        // Bare semantic tag; Hub/standalone prepends `aiveos:<runnerId>:`.
        tag: `approval:${event.approval.requestId}`,
        threadId: event.approval.threadId,
        requestId: event.approval.requestId,
        url: `/chat/${encodeURIComponent(event.approval.threadId)}`,
        ts: Date.now(),
      })
      return
    }

    if (event.kind === 'approval.resolved') {
      this.#emit({
        kind: 'dismiss',
        title: '',
        body: '',
        tag: `approval:${event.requestId}`,
        threadId: event.threadId,
        requestId: event.requestId,
        ts: Date.now(),
      })
      return
    }

    if (event.kind === 'turn.completed' && event.status !== 'inProgress') {
      const startedAt = this.#turnStarts.get(event.threadId)
      this.#turnStarts.delete(event.threadId)
      if (event.status !== 'completed' && event.status !== 'failed') return
      const durationSec = startedAt ? Math.round((Date.now() - startedAt) / 1000) : undefined
      const sessionTitle = this.#titles.get(event.threadId) || 'AiveOS 会话'
      this.#emit({
        kind: event.status === 'failed' ? 'failed' : 'completed',
        title: event.status === 'failed' ? `${sessionTitle} · 执行出错` : `${sessionTitle} · 任务完成`,
        body:
          event.status === 'failed'
            ? event.error?.message || '本轮任务执行失败，请查看详情。'
            : durationSec && durationSec >= 2
              ? `耗时 ${durationSec} 秒，点击查看结果。`
              : '本轮任务已完成，点击查看结果。',
        tag: `turn:${event.threadId}:${event.turnId}`,
        threadId: event.threadId,
        ...(durationSec !== undefined ? { durationSec } : {}),
        url: `/chat/${encodeURIComponent(event.threadId)}`,
        ts: Date.now(),
      })
    }
  }

  #emit(payload: WebPushNotificationPayload): void {
    emitRunnerNotify(payload)
  }
}
