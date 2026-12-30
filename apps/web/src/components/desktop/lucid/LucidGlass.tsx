import { ImagePlus, Pause, Play, RotateCcw, Trash2, Wallpaper, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { accept, controls, defaults, localWallpaper, readAppearance, storageKey, validateWallpaper } from './wallpaper'
import './lucid.css'
import './panel.css'

const scenes = { mist: '雾林', dusk: '暮光' } as const
const label = '壁纸与玻璃'

function LocalMedia({ file, paused, onError }: { file: File; paused: boolean; onError: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [url, setUrl] = useState('')
  useEffect(() => {
    const source = URL.createObjectURL(file)
    setUrl(source)
    return () => URL.revokeObjectURL(source)
  }, [file])

  useEffect(() => {
    const player = video.current
    if (!player || !url) return
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    function sync() {
      if (!player) return
      if (paused || document.hidden || motion.matches) player.pause()
      else
        void player.play().catch(() => {
          // Autoplay may be blocked. Keep the poster frame visible.
        })
    }
    sync()
    motion.addEventListener('change', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      motion.removeEventListener('change', sync)
      document.removeEventListener('visibilitychange', sync)
      player.pause()
    }
  }, [paused, url])
  if (!url) return null
  return file.type.startsWith('video/') ? (
    <video ref={video} src={url} muted loop playsInline onError={onError} />
  ) : (
    <img src={url} alt="" onError={onError} />
  )
}

export default function LucidGlass() {
  const [prefs, setPrefs] = useState(readAppearance)
  const lastSaved = useRef(prefs)
  const [loadMedia, setLoadMedia] = useState(prefs.enabled && prefs.scene === 'local')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const { enabled, scene, shade, glass, blur, paused } = prefs

  useLayoutEffect(() => {
    const shell = trigger.current?.closest<HTMLElement>('.desktop-workbench.app-height')
    if (!shell || !enabled) return
    shell.dataset.lucid = scene
    shell.style.setProperty('--lucid-shade', String(shade / 100))
    shell.style.setProperty('--lucid-glass', String(glass / 100))
    shell.style.setProperty('--lucid-blur', `${blur}px`)
    return () => {
      delete shell.dataset.lucid
      for (const key of ['shade', 'glass', 'blur']) shell.style.removeProperty(`--lucid-${key}`)
    }
  }, [enabled, scene, shade, glass, blur])

  useEffect(() => {
    // Don't create a database for people who never use wallpaper.
    if (!loadMedia) return
    let disposed = false
    localWallpaper()
      .then((media) => {
        if (disposed) return
        setFile(media)
        if (!media) setPrefs((p) => (p.scene === 'local' ? { ...p, scene: 'mist' } : p))
      })
      .catch(() => {
        if (!disposed) setError('无法读取本地壁纸，正在使用内置壁纸。')
      })
      .finally(() => {
        if (!disposed) setBusy(false)
      })
    return () => {
      disposed = true
    }
  }, [loadMedia])

  useEffect(() => {
    if (prefs === lastSaved.current) return
    try {
      localStorage.setItem(storageKey, JSON.stringify(prefs))
      lastSaved.current = prefs
    } catch {
      setError('浏览器限制了本地存储，本次调整仅在当前页面生效。')
    }
  }, [prefs])

  async function changeFile(next: File | null) {
    setBusy(true)
    setError('')
    try {
      if (next) await validateWallpaper(next)
      await localWallpaper(next)
      setFile(next)
      setPrefs((p) =>
        next
          ? { ...p, enabled: true, scene: 'local', paused: false }
          : { ...p, scene: p.scene === 'local' ? 'mist' : p.scene },
      )
    } catch (reason) {
      setError(reason instanceof Error && reason.name === 'Error' ? reason.message : '本地存储空间不足或不可用。')
    } finally {
      setBusy(false)
    }
  }

  const moving = scene === 'mist' || (scene === 'local' && file?.type.startsWith('video/'))
  const current = scene === 'local' && !file ? 'mist' : scene

  return (
    <>
      {enabled && (
        <div className="lucid-sky" data-scene={current} data-paused={paused} aria-hidden="true">
          {scene === 'local' && file && (
            <LocalMedia
              file={file}
              paused={paused}
              onError={() => {
                setError('壁纸无法解码，已切回雾林。')
                setPrefs((p) => ({ ...p, scene: 'mist' }))
              }}
            />
          )}
        </div>
      )}
      <button
        type="button"
        className="workbench-icon lucid-trigger"
        ref={trigger}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        onClick={() => {
          setLoadMedia(true)
          panel.current?.showModal()
        }}
      >
        <Wallpaper aria-hidden="true" size={17} strokeWidth={1.65} />
      </button>
      <dialog ref={panel} className="lucid-panel" aria-label={label}>
        <header>
          <Wallpaper size={17} aria-hidden="true" />
          <h2>{label}</h2>
          <button type="button" aria-label="关闭外观设置" onClick={() => panel.current?.close()}>
            <X size={17} aria-hidden="true" />
          </button>
        </header>
        <div className="lucid-row">
          <span>启用主题</span>
          <button
            type="button"
            role="switch"
            aria-label="启用主题"
            aria-checked={enabled}
            onClick={() => setPrefs({ ...prefs, enabled: !enabled })}
          >
            <span />
          </button>
        </div>
        <div className="lucid-scenes">
          {(['mist', 'dusk'] as const).map((key) => (
            <button
              key={key}
              type="button"
              data-scene={key}
              aria-pressed={enabled && scene === key}
              onClick={() => setPrefs({ ...prefs, enabled: true, scene: key })}
            >
              {scenes[key]}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={enabled && scene === 'local'}
            disabled={busy}
            onClick={() => (file ? setPrefs({ ...prefs, enabled: true, scene: 'local' }) : picker.current?.click())}
          >
            <ImagePlus size={17} aria-hidden="true" />
            {file ? '我的壁纸' : '图片或视频'}
          </button>
        </div>
        <input
          ref={picker}
          type="file"
          aria-label="选择本地壁纸"
          hidden
          accept={accept}
          onChange={(e) => {
            const selected = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (selected) void changeFile(selected)
          }}
        />
        {file && (
          <div className="lucid-row lucid-file">
            <span title={file.name}>{file.name}</span>
            <button type="button" disabled={busy} onClick={() => picker.current?.click()}>
              更换
            </button>
            <button type="button" disabled={busy} aria-label="移除本地壁纸" onClick={() => void changeFile(null)}>
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <fieldset disabled={!enabled}>
          {controls.map(({ key, label: name, min, max, unit }) => (
            <label key={key}>
              <span>{name}</span>
              <input
                type="range"
                min={min}
                max={max}
                value={prefs[key]}
                aria-label={name}
                onChange={(e) => setPrefs({ ...prefs, [key]: e.currentTarget.valueAsNumber })}
              />
              <output>
                {prefs[key]}
                {unit}
              </output>
            </label>
          ))}
          {moving && (
            <button type="button" className="lucid-motion" onClick={() => setPrefs({ ...prefs, paused: !paused })}>
              {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
              {paused ? '继续播放' : '暂停动态效果'}
            </button>
          )}
        </fieldset>
        <footer>
          <button type="button" onClick={() => setPrefs(defaults)}>
            <RotateCcw size={14} aria-hidden="true" />
            恢复默认
          </button>
          <button type="button" onClick={() => panel.current?.close()}>
            完成
          </button>
        </footer>
      </dialog>
    </>
  )
}
