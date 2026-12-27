import crypto from 'node:crypto'
import type { WebPushNotificationPayload } from '@aiveos/protocol'

type NotifyListener = (payload: WebPushNotificationPayload) => void

const listeners = new Set<NotifyListener>()

export function subscribeRunnerNotify(listener: NotifyListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function emitRunnerNotify(payload: WebPushNotificationPayload): void {
  for (const listener of [...listeners]) {
    try {
      listener(payload)
    } catch {
      // A failing notification sink must never break event delivery.
    }
  }
}

export function encodeNotifyFramePayload(payload: WebPushNotificationPayload): { id: string; payload: string } {
  return {
    id: crypto.randomUUID(),
    payload: JSON.stringify(payload),
  }
}
