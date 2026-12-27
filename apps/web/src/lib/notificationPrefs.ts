import { create } from 'zustand'

export interface NotificationPrefs {
  desktopEnabled: boolean
  soundEnabled: boolean
  onlyWhenBackground: boolean
  onApproval: boolean
  onCompleted: boolean
  onError: boolean
  minDurationSec: number
}

const STORAGE_KEY = 'aiveos.notifications.v1'

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  desktopEnabled: false,
  soundEnabled: true,
  onlyWhenBackground: true,
  onApproval: true,
  onCompleted: true,
  onError: true,
  minDurationSec: 0,
}

function readPrefs(): NotificationPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (!raw || typeof raw !== 'object') return DEFAULT_NOTIFICATION_PREFS
    return {
      desktopEnabled:
        typeof raw.desktopEnabled === 'boolean' ? raw.desktopEnabled : DEFAULT_NOTIFICATION_PREFS.desktopEnabled,
      soundEnabled: typeof raw.soundEnabled === 'boolean' ? raw.soundEnabled : DEFAULT_NOTIFICATION_PREFS.soundEnabled,
      onlyWhenBackground:
        typeof raw.onlyWhenBackground === 'boolean'
          ? raw.onlyWhenBackground
          : DEFAULT_NOTIFICATION_PREFS.onlyWhenBackground,
      onApproval: typeof raw.onApproval === 'boolean' ? raw.onApproval : DEFAULT_NOTIFICATION_PREFS.onApproval,
      onCompleted: typeof raw.onCompleted === 'boolean' ? raw.onCompleted : DEFAULT_NOTIFICATION_PREFS.onCompleted,
      onError: typeof raw.onError === 'boolean' ? raw.onError : DEFAULT_NOTIFICATION_PREFS.onError,
      minDurationSec:
        typeof raw.minDurationSec === 'number' && Number.isFinite(raw.minDurationSec) && raw.minDurationSec >= 0
          ? Math.min(300, Math.round(raw.minDurationSec))
          : DEFAULT_NOTIFICATION_PREFS.minDurationSec,
    }
  } catch {
    return DEFAULT_NOTIFICATION_PREFS
  }
}

function savePrefs(prefs: NotificationPrefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    /* ignore storage quota errors */
  }
}

interface NotificationPrefsStore {
  prefs: NotificationPrefs
  update: (patch: Partial<NotificationPrefs>) => void
  reset: () => void
}

export const useNotificationPrefs = create<NotificationPrefsStore>((set) => ({
  prefs: readPrefs(),
  update: (patch) =>
    set((state) => {
      const next = { ...state.prefs, ...patch }
      savePrefs(next)
      return { prefs: next }
    }),
  reset: () => {
    savePrefs(DEFAULT_NOTIFICATION_PREFS)
    set({ prefs: DEFAULT_NOTIFICATION_PREFS })
  },
}))
