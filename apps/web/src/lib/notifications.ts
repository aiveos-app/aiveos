import type { AgentEvent } from '@aiveos/protocol'
import { useNotificationPrefs } from './notificationPrefs'
import { type NotificationToneKind, playNotificationTone, wireAudioUnlock } from './notificationSound'
import { registerLogoutCleanup, workbenchRuntime } from './runtime'

export interface NotificationTarget {
  runnerId?: string
  threadId?: string
  url?: string
}

type NavigateListener = (target: NotificationTarget) => void
type ActiveFocusResolver = () => { runnerId?: string; threadId?: string } | null

const navigateListeners = new Set<NavigateListener>()
const openNotifications = new Map<string, Notification>()
const sessionTitles = new Map<string, string>()
const turnStartedAt = new Map<string, number>()
const recentTags = new Map<string, number>()
let activeFocusResolver: ActiveFocusResolver | null = null
let swMessageWired = false

const DEDUP_WINDOW_MS = 3000
const MAX_TRACKED = 500

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key)
  if (map.size >= MAX_TRACKED) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
}

function notificationTag(scope: string, semanticTag: string): string {
  return `aiveos:${scope || 'local'}:${semanticTag}`
}

registerLogoutCleanup(() => {
  for (const notification of openNotifications.values()) {
    try {
      notification.close()
    } catch {
      /* ignore */
    }
  }
  openNotifications.clear()
  sessionTitles.clear()
  turnStartedAt.clear()
  recentTags.clear()
})

export function desktopNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window
}

export function desktopNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!desktopNotificationSupported()) return 'unsupported'
  return window.Notification.permission
}

export async function requestDesktopNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!desktopNotificationSupported()) return 'unsupported'
  if (window.Notification.permission === 'granted') return 'granted'
  try {
    return await window.Notification.requestPermission()
  } catch {
    return window.Notification.permission
  }
}

export function setNotificationFocusResolver(resolver: ActiveFocusResolver | null): void {
  activeFocusResolver = resolver
}

export function subscribeNotificationNavigate(listener: NavigateListener): () => void {
  navigateListeners.add(listener)
  wireServiceWorkerNavigation()
  return () => {
    navigateListeners.delete(listener)
  }
}

function dispatchNavigate(target: NotificationTarget): void {
  for (const listener of [...navigateListeners]) {
    try {
      listener(target)
    } catch {
      /* ignore listener errors */
    }
  }
}

function wireServiceWorkerNavigation(): void {
  if (swMessageWired || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  swMessageWired = true
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data as { type?: string; runnerId?: string; threadId?: string; url?: string } | null
    if (data?.type !== 'aiveos:navigate') return
    dispatchNavigate({ runnerId: data.runnerId, threadId: data.threadId, url: data.url })
  })
}

function sessionKey(scope: string, threadId: string): string {
  return `${scope}:${threadId}`
}

function isFocusedOnThread(scope: string, threadId: string): boolean {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return false
  const focused = activeFocusResolver?.()
  if (!focused?.threadId) return false
  if (focused.threadId !== threadId) return false
  if (scope && focused.runnerId && focused.runnerId !== scope) return false
  return true
}

function showBrowserNotification(title: string, body: string, tag: string, target: NotificationTarget): boolean {
  if (workbenchRuntime().nativeNotifications) return false
  if (!desktopNotificationSupported() || window.Notification.permission !== 'granted') return false
  try {
    const notification = new window.Notification(title, {
      body,
      tag,
      icon: '/icon-192.png',
      data: target,
    })
    openNotifications.set(tag, notification)
    notification.onclick = () => {
      window.focus()
      notification.close()
      openNotifications.delete(tag)
      dispatchNavigate(target)
    }
    notification.onclose = () => {
      if (openNotifications.get(tag) === notification) openNotifications.delete(tag)
    }
    return true
  } catch {
    return false
  }
}

export function dismissBrowserNotification(tag: string): void {
  const open = openNotifications.get(tag)
  if (open) {
    open.close()
    openNotifications.delete(tag)
  }
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.ready
      .then((reg) => reg.getNotifications({ tag }))
      .then((list) => {
        for (const item of list) item.close()
      })
      .catch(() => {})
  }
}

function pruneRecentTags(now: number): void {
  if (recentTags.size < 40) return
  for (const [k, ts] of recentTags) {
    if (now - ts > DEDUP_WINDOW_MS * 4) recentTags.delete(k)
  }
}

function triggerNotification(opts: {
  kind: NotificationToneKind
  title: string
  body: string
  tag: string
  runnerId?: string
  threadId?: string
  bypassFocusCheck?: boolean
}): { sounded: boolean; notified: boolean } {
  wireAudioUnlock()
  const { prefs } = useNotificationPrefs.getState()
  const now = Date.now()
  if (!opts.bypassFocusCheck) {
    const prev = recentTags.get(opts.tag)
    if (prev && now - prev < DEDUP_WINDOW_MS) return { sounded: false, notified: false }
    recentTags.set(opts.tag, now)
    pruneRecentTags(now)
  }

  const focusedHere =
    !opts.bypassFocusCheck && opts.threadId ? isFocusedOnThread(opts.runnerId ?? '', opts.threadId) : false

  const shouldAlert = opts.bypassFocusCheck || !prefs.onlyWhenBackground || !focusedHere
  if (!shouldAlert) return { sounded: false, notified: false }

  const sounded = prefs.soundEnabled ? playNotificationTone(opts.kind) : false
  const notified = prefs.desktopEnabled
    ? showBrowserNotification(opts.title, opts.body, opts.tag, {
        runnerId: opts.runnerId,
        threadId: opts.threadId,
      })
    : false
  return { sounded, notified }
}

export function sendTestDesktopNotification(): { sounded: boolean; notified: boolean } {
  return triggerNotification({
    kind: 'test',
    title: 'AiveOS 通知测试',
    body: '桌面通知与提示音已就绪，待审批或任务完成时会及时提醒你。',
    tag: `aiveos:test:${Date.now()}`,
    bypassFocusCheck: true,
  })
}

export function receiveNotificationEvent(scope: string, event: AgentEvent): void {
  if (event.kind === 'thread.title' && event.title) {
    setBounded(sessionTitles, sessionKey(scope, event.threadId), event.title)
    return
  }

  if (event.kind === 'turn.started') {
    setBounded(turnStartedAt, sessionKey(scope, event.threadId), Date.now())
    return
  }

  if (event.kind === 'approval.resolved') {
    dismissBrowserNotification(notificationTag(scope, `approval:${event.requestId}`))
    return
  }

  const { prefs } = useNotificationPrefs.getState()
  if (!prefs.desktopEnabled && !prefs.soundEnabled) return

  if (event.kind === 'approval.requested') {
    if (!prefs.onApproval) return
    const key = sessionKey(scope, event.approval.threadId)
    const sessionTitle = sessionTitles.get(key)
    const isInput = event.approval.type === 'userInput'
    const title = sessionTitle
      ? `${sessionTitle} · ${isInput ? '等待回复' : '等待审批'}`
      : isInput
        ? '等待你的回复'
        : '等待审批确认'
    const body =
      event.approval.title || event.approval.reason || (isInput ? 'Agent 提出了问题等待回答' : '有操作需要你确认')
    triggerNotification({
      kind: 'approval',
      title,
      body,
      tag: notificationTag(scope, `approval:${event.approval.requestId}`),
      runnerId: scope || undefined,
      threadId: event.approval.threadId,
    })
    return
  }

  if (event.kind === 'turn.completed' && event.status !== 'inProgress') {
    const key = sessionKey(scope, event.threadId)
    const started = turnStartedAt.get(key)
    turnStartedAt.delete(key)
    if (event.status !== 'completed' && event.status !== 'failed') return
    const durationSec = started ? Math.round((Date.now() - started) / 1000) : undefined
    const sessionTitle = sessionTitles.get(key) || 'AiveOS 会话'

    if (event.status === 'failed') {
      if (!prefs.onError) return
      triggerNotification({
        kind: 'failed',
        title: `${sessionTitle} · 执行出错`,
        body: event.error?.message || '本轮任务执行失败，点击查看详情。',
        tag: notificationTag(scope, `turn:${event.threadId}:${event.turnId}`),
        runnerId: scope || undefined,
        threadId: event.threadId,
      })
      return
    }

    if (!prefs.onCompleted) return
    if (prefs.minDurationSec > 0 && durationSec !== undefined && durationSec < prefs.minDurationSec) return
    triggerNotification({
      kind: 'completed',
      title: `${sessionTitle} · 任务完成`,
      body:
        durationSec && durationSec >= 2 ? `耗时 ${durationSec} 秒，点击查看结果。` : '本轮任务已完成，点击查看结果。',
      tag: notificationTag(scope, `turn:${event.threadId}:${event.turnId}`),
      runnerId: scope || undefined,
      threadId: event.threadId,
    })
  }
}
