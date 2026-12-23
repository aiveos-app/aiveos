type CaptureTrack = MediaStreamTrack & { restrictTo?: (target: object) => Promise<void> }

const VIDEO_TYPES = ['video/mp4;codecs=avc1.42001f', 'video/webm;codecs=vp8']
const FRAME_RATE = 24
const MAX_WIDTH = 1920
const MAX_HEIGHT = 1080

function isVisible(element: HTMLElement) {
  const { width, height } = element.getBoundingClientRect()
  return element.isConnected && width > 0 && height > 0
}

async function waitForVideo(video: HTMLVideoElement, signal: AbortSignal) {
  const waiting = AbortSignal.any([signal, AbortSignal.timeout(5_000)])
  waiting.throwIfAborted()
  let cancel = () => {}
  try {
    await Promise.race([
      video.play(),
      new Promise<never>((_, reject) => {
        cancel = () => reject(new Error('没有收到录制画面，请保持录制区域可见后重试。'))
        waiting.addEventListener('abort', cancel, { once: true })
      }),
    ])
  } finally {
    waiting.removeEventListener('abort', cancel)
  }
}

function encodeVideo(
  stream: MediaStream,
  source: MediaStreamTrack,
  element: HTMLElement,
  signal: AbortSignal,
  videoBitsPerSecond: number,
  onStart: () => void,
) {
  const mimeType = VIDEO_TYPES.find((type) => MediaRecorder.isTypeSupported(type))
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond })
  return new Promise<Blob>((resolve, reject) => {
    const chunks: Blob[] = []
    const stop = () => {
      if (recorder.state !== 'inactive') recorder.stop()
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) stop()
    })
    const cleanup = () => {
      observer.disconnect()
      source.removeEventListener('ended', stop)
      signal.removeEventListener('abort', stop)
    }
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data)
    }
    recorder.onstop = () => {
      cleanup()
      if (chunks.length) resolve(new Blob(chunks, { type: recorder.mimeType }))
      else reject(new Error('没有录到画面，请重新录制。'))
    }
    recorder.onerror = () => {
      cleanup()
      reject(new Error('视频编码失败，请重新录制。'))
    }
    recorder.start()
    source.addEventListener('ended', stop, { once: true })
    signal.addEventListener('abort', stop, { once: true })
    observer.observe(element)
    onStart()
  })
}

async function recordVideo(source: MediaStreamTrack, element: HTMLElement, signal: AbortSignal, onStart: () => void) {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = new MediaStream([source])
  let output: MediaStream | undefined
  let timer: number | undefined
  try {
    await waitForVideo(video, signal)
    signal.throwIfAborted()
    if (!isVisible(element) || source.readyState !== 'live') throw new Error('录制区域已关闭或共享已结束。')

    const { videoWidth, videoHeight } = video
    if (!videoWidth || !videoHeight) throw new Error('没有收到录制画面，请重新录制。')
    const scale = Math.min(1, MAX_WIDTH / videoWidth, MAX_HEIGHT / videoHeight)
    const width = Math.max(2, Math.floor((videoWidth * scale) / 2) * 2)
    const height = Math.max(2, Math.floor((videoHeight * scale) / 2) * 2)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('无法初始化录制画面。')

    // Keep the encoder's dimensions fixed when the captured pane or viewport changes.
    const draw = () => {
      const { videoWidth, videoHeight } = video
      if (!videoWidth || !videoHeight || source.muted || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return
      const ratio = Math.min(width / videoWidth, height / videoHeight)
      const fittedWidth = videoWidth * ratio
      const fittedHeight = videoHeight * ratio
      context.fillStyle = '#000'
      context.fillRect(0, 0, width, height)
      context.drawImage(video, (width - fittedWidth) / 2, (height - fittedHeight) / 2, fittedWidth, fittedHeight)
    }
    draw()
    output = canvas.captureStream(FRAME_RATE)
    timer = window.setInterval(draw, 1000 / FRAME_RATE)
    const bitrate = Math.max(1_500_000, Math.round(width * height * FRAME_RATE * 0.15))
    return await encodeVideo(output, source, element, signal, bitrate, onStart)
  } finally {
    window.clearInterval(timer)
    for (const track of output?.getTracks() ?? []) track.stop()
    video.pause()
    video.srcObject = null
  }
}

export async function recordWorkbenchElement(
  element: HTMLElement | null,
  signal: AbortSignal,
  onStart: () => void,
): Promise<Blob> {
  const { RestrictionTarget } = globalThis as typeof globalThis & {
    RestrictionTarget?: { fromElement: (element: Element) => Promise<object> }
  }
  if (!globalThis.isSecureContext) throw new Error('请通过 HTTPS 或本机 localhost 打开工作台后录制。')
  if (!RestrictionTarget || !navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder !== 'function') {
    throw new Error('当前浏览器不支持局部录制，请使用新版桌面 Chrome 或 Edge。')
  }
  if (!element || !isVisible(element)) throw new Error('请先打开要录制的会话或预览。')

  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'browser' },
    audio: false,
    preferCurrentTab: true,
    surfaceSwitching: 'exclude',
  } as DisplayMediaStreamOptions)
  try {
    signal.throwIfAborted()
    if (!isVisible(element)) throw new Error('录制区域已关闭。')
    const track = stream.getVideoTracks()[0] as CaptureTrack | undefined
    if (!track?.restrictTo || track.getSettings().displaySurface !== 'browser') {
      throw new Error('请在浏览器的共享窗口中选择当前 AiveOS 标签页。')
    }
    const target = await RestrictionTarget.fromElement(element)
    try {
      // The recorder only receives frames after the browser restricts the track.
      await track.restrictTo(target)
    } catch {
      throw new Error('无法限定录制区域，请确认选择的是当前 AiveOS 标签页。')
    }
    return await recordVideo(track, element, signal, onStart)
  } finally {
    for (const track of stream.getTracks()) track.stop()
  }
}
