import type { WebPushNotificationPrefs } from '@aiveos/protocol'
import { api } from './api'
import { useNotificationPrefs } from './notificationPrefs'
import { requestDesktopNotificationPermission } from './notifications'

export interface WebPushState {
  browserSupported: boolean
  secureContext: boolean
  serverSupported: boolean
  subscribed: boolean
  subscriptionCount: number
  publicKey: string | null
  endpoint?: string
  reason?: string
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = window.atob(base64)
  const output = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i)
  return output
}

function toBase64Url(buffer: ArrayBuffer | null): string {
  if (!buffer) return ''
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

async function ensureServiceWorker(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('/sw.js')
  if (existing) return existing
  return navigator.serviceWorker.register('/sw.js')
}

export async function readWebPushState(): Promise<WebPushState> {
  const secureContext = typeof window !== 'undefined' && window.isSecureContext
  const browserSupported =
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window

  let serverSupported = false
  let publicKey: string | null = null
  let subscriptionCount = 0
  try {
    const config = await api.webPushConfig()
    serverSupported = Boolean(config.supported && config.publicKey)
    publicKey = config.publicKey
    subscriptionCount = config.subscriptionCount
  } catch {
    serverSupported = false
  }

  if (!secureContext) {
    return {
      browserSupported,
      secureContext,
      serverSupported,
      subscribed: false,
      subscriptionCount,
      publicKey,
      reason: 'PWA 推送要求使用 HTTPS（或 localhost）访问。',
    }
  }
  if (!browserSupported) {
    return {
      browserSupported,
      secureContext,
      serverSupported,
      subscribed: false,
      subscriptionCount,
      publicKey,
      reason: '当前浏览器不支持 Web Push（iOS 需先“添加到主屏幕”后打开）。',
    }
  }

  let endpoint: string | undefined
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js')
    const sub = await reg?.pushManager.getSubscription()
    endpoint = sub?.endpoint
  } catch {
    /* ignore */
  }

  return {
    browserSupported,
    secureContext,
    serverSupported,
    subscribed: Boolean(endpoint),
    subscriptionCount,
    publicKey,
    endpoint,
  }
}

export async function enableWebPush(): Promise<WebPushState> {
  const perm = await requestDesktopNotificationPermission()
  if (perm !== 'granted') {
    throw new Error(perm === 'denied' ? '通知权限已被浏览器拦截，请在站点设置中允许通知。' : '未获得通知权限。')
  }
  const config = await api.webPushConfig()
  if (!config.supported || !config.publicKey) {
    throw new Error('服务端未启用 Web Push。')
  }
  const reg = await ensureServiceWorker()
  const readyReg = (await navigator.serviceWorker.ready.catch(() => reg)) ?? reg
  const existing = await readyReg.pushManager.getSubscription()
  const sub =
    existing ??
    (await readyReg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(config.publicKey),
    }))

  const p256dh = toBase64Url(sub.getKey('p256dh'))
  const auth = toBase64Url(sub.getKey('auth'))
  if (!p256dh || !auth) throw new Error('浏览器未返回推送密钥，请重试。')

  const { prefs } = useNotificationPrefs.getState()
  await api.subscribeWebPush({
    endpoint: sub.endpoint,
    expirationTime: sub.expirationTime,
    keys: { p256dh, auth },
    deviceName: navigator.userAgent.slice(0, 80),
    prefs: {
      onApproval: prefs.onApproval,
      onCompleted: prefs.onCompleted,
      onError: prefs.onError,
      minDurationSec: prefs.minDurationSec,
    },
  })
  return readWebPushState()
}

export async function syncWebPushPrefs(prefs: WebPushNotificationPrefs): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
    const reg = await navigator.serviceWorker.getRegistration('/sw.js')
    const sub = await reg?.pushManager.getSubscription()
    if (!sub) return
    await api.updateWebPushPrefs({ endpoint: sub.endpoint, prefs })
  } catch {
    /* best-effort sync */
  }
}

export async function disableWebPush(): Promise<WebPushState> {
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js')
    const sub = await reg?.pushManager.getSubscription()
    if (sub) {
      await api.unsubscribeWebPush(sub.endpoint).catch(() => {})
      await sub.unsubscribe().catch(() => {})
    }
  } catch {
    /* ignore */
  }
  return readWebPushState()
}

export async function sendTestWebPush() {
  return api.testWebPush()
}
