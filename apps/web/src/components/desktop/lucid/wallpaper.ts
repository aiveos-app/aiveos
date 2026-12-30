export type Appearance = {
  enabled: boolean
  scene: 'mist' | 'dusk' | 'local'
  shade: number
  glass: number
  blur: number
  paused: boolean
}

export const defaults: Appearance = { enabled: false, scene: 'mist', shade: 43, glass: 54, blur: 13, paused: false }
export const controls = [
  { key: 'shade', label: '背景压暗', min: 0, max: 90, unit: '%' },
  { key: 'glass', label: '面板不透明度', min: 15, max: 95, unit: '%' },
  { key: 'blur', label: '玻璃模糊', min: 0, max: 28, unit: 'px' },
] as const
export const storageKey = 'aiveos.lucid.v1'

export function readAppearance(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (!saved || typeof saved !== 'object') return defaults
    const prefs = { ...defaults, enabled: saved.enabled === true, paused: saved.paused === true }
    if (saved.scene === 'local' || saved.scene === 'dusk') prefs.scene = saved.scene
    for (const { key, min, max } of controls) {
      const value = saved[key]
      if (Number.isFinite(value)) prefs[key] = Math.max(min, Math.min(max, Math.round(value)))
    }
    return prefs
  } catch {
    return defaults
  }
}

const fileTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'video/mp4', 'video/webm']
export const accept = fileTypes.join(',')

export function validateWallpaper(file: File) {
  if (!fileTypes.includes(file.type)) return Promise.reject(new Error('请选择 JPG、PNG、WebP、AVIF、GIF、MP4 或 WebM'))
  if (file.size > 128 * 1024 ** 2) return Promise.reject(new Error('请选择 128 MB 以内的文件'))
  const url = URL.createObjectURL(file)
  const media = document.createElement(file.type.startsWith('video/') ? 'video' : 'img')
  return new Promise<void>((resolve, reject) => {
    const failed = () => reject(new Error('浏览器无法播放或显示该文件，请换一个文件'))
    media.onerror = failed
    if (media instanceof HTMLVideoElement) {
      media.muted = true
      media.preload = 'metadata'
      media.onloadedmetadata = () => resolve()
    } else media.onload = () => resolve()
    media.src = url
  }).finally(() => {
    URL.revokeObjectURL(url)
    media.removeAttribute('src')
  })
}

// The workbench can be served over plain LAN HTTP. IndexedDB persists one local
// Blob without requiring a file-system permission or a Hub upload endpoint.
export function localWallpaper(change?: File | null): Promise<File | null> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('aiveos.lucid', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('media')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction('media', change === undefined ? 'readonly' : 'readwrite')
        const store = tx.objectStore('media')
        const request = change === undefined ? store.get('current') : null
        if (change === null) store.delete('current')
        else if (change) store.put(change, 'current')
        tx.oncomplete = () => resolve(request?.result instanceof File ? request.result : (change ?? null))
        tx.onabort = () => reject(tx.error)
      } catch (error) {
        reject(error)
      } finally {
        db.close()
      }
    }
  })
}
