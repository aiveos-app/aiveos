/** Web Push (VAPID / RFC 8291) subscription & notification contracts. */

export interface WebPushNotificationPrefs {
  onApproval?: boolean
  onCompleted?: boolean
  onError?: boolean
  minDurationSec?: number
}

export interface WebPushSubscriptionInput {
  endpoint: string
  expirationTime?: number | null
  keys: {
    p256dh: string
    auth: string
  }
  deviceName?: string
  prefs?: WebPushNotificationPrefs
}

export interface WebPushPrefsUpdateRequest {
  endpoint: string
  prefs: WebPushNotificationPrefs
}

export interface WebPushConfigResponse {
  supported: boolean
  publicKey: string | null
  subscriptionCount: number
}

export interface WebPushTestResponse {
  ok: true
  sent: number
  failed: number
  removed: number
}

export type NotificationEventKind = 'approval' | 'completed' | 'failed' | 'test' | 'dismiss'

export interface WebPushNotificationPayload {
  kind: NotificationEventKind
  title: string
  body: string
  tag: string
  runnerId?: string
  runnerName?: string
  threadId?: string
  requestId?: string
  durationSec?: number
  url?: string
  ts: number
}
