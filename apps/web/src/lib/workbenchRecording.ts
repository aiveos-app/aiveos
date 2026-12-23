type CaptureTrack = MediaStreamTrack & { restrictTo?: (target: object) => Promise<void> }

const VIDEO_TYPES = ['video/mp4;codecs=avc1.42001f', 'video/webm;codecs=vp8']

function isVisible(element: HTMLElement) {
  const { width, height } = element.getBoundingClientRect()
  return element.isConnected && width > 0 && height > 0
}

async function waitForFrame(track: MediaStreamTrack, signal: AbortSignal) {
  const capture =
    typeof ImageCapture === 'function'
      ? (new ImageCapture(track) as ImageCapture & { grabFrame?: () => Promise<ImageBitmap> })
      : undefined
  const waiting = AbortSignal.any([signal, AbortSignal.timeout(5_000)])
  waiting.throwIfAborted()
  let video: HTMLVideoElement | undefined
  const play = () => {
    waiting.throwIfAborted()
    video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = new MediaStream([track])
    return video.play()
  }
  let cancel = () => {}
  try {
    await Promise.race([
      capture?.grabFrame ? capture.grabFrame().then((frame) => frame.close(), play) : play(),
      new Promise<never>((_, reject) => {
        cancel = () => reject(new Error('没有收到录制画面，请保持录制区域可见后重试。'))
        waiting.addEventListener('abort', cancel, { once: true })
      }),
    ])
  } finally {
    waiting.removeEventListener('abort', cancel)
    if (video) {
      video.pause()
      video.srcObject = null
    }
  }
}

function recordTrack(track: MediaStreamTrack, element: HTMLElement, signal: AbortSignal, onStart: () => void) {
  const stream = new MediaStream([track])
  const mimeType = VIDEO_TYPES.find((type) => MediaRecorder.isTypeSupported(type))
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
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
    signal.addEventListener('abort', stop, { once: true })
    observer.observe(element)
    onStart()
  })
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
    await waitForFrame(track, signal)
    signal.throwIfAborted()
    if (!isVisible(element) || track.readyState !== 'live') throw new Error('录制区域已关闭或共享已结束。')
    return await recordTrack(track, element, signal, onStart)
  } finally {
    for (const track of stream.getTracks()) track.stop()
  }
}
