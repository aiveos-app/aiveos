import { prepareImage, type PreparedImage } from './image'
import { previewTarget } from './preview'

export type Box = { x: number; y: number; w: number; h: number }
export function feedbackLocation(address: string) {
  const target = previewTarget(address)
  if (!target) return '预览页面'
  const path = target.path
    .split(/[?#]/)[0]
    .replace(/\/(?:api|ws)\/preview-app\/[a-f0-9]{48}/gi, '')
    .replace(/[a-f0-9]{48}/gi, '[已隐藏]')
    .slice(0, 300)
  return 'http://' + (target.ipv6 ? '[::1]' : 'localhost') + ':' + target.port + (path || '/')
}

type RegionCapture = {
  CropTarget?: { fromElement: (element: Element) => Promise<unknown> }
}
const targetApi = () => (globalThis as RegionCapture).CropTarget
export const canCapture = () => Boolean(targetApi() && navigator.mediaDevices?.getDisplayMedia)
function asImage(canvas: HTMLCanvasElement) {
  return new Promise<PreparedImage>((resolve, reject) =>
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('无法生成预览截图'))
      prepareImage(new File([blob], 'preview.png', { type: 'image/png' })).then(resolve, reject)
    }),
  )
}
// Fail closed: no video or canvas ever receives the unbounded display stream.
export async function capturePreview(frame: HTMLIFrameElement) {
  const region = targetApi()
  if (!region) throw new Error('当前浏览器请使用上传截图。')
  if (!frame.isConnected) throw new Error('预览已关闭。')
  // Register the crop target before capture starts, including for static documents.
  const target = await region.fromElement(frame)
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: false,
    preferCurrentTab: true,
  } as DisplayMediaStreamOptions)
  const video = document.createElement('video')
  let timer: number | undefined
  try {
    const track = stream.getVideoTracks()[0] as MediaStreamTrack & { cropTo?: (target: unknown) => Promise<void> }
    if (!track?.cropTo || !frame.isConnected || track.getSettings().displaySurface !== 'browser')
      throw new Error('请选择当前标签页。')
    const bitmap = async () => {
      await track.cropTo!(target)
      if (!frame.isConnected || track.readyState !== 'live') throw new Error()
      // An off-DOM video can remain paused indefinitely on a static page.
      // Read one cropped frame directly when the browser supports ImageCapture.
      const canvas = document.createElement('canvas')
      const capture =
        typeof ImageCapture === 'function'
          ? (new ImageCapture(track) as ImageCapture & { grabFrame?: () => Promise<ImageBitmap> })
          : undefined
      if (capture?.grabFrame) {
        const shot = await capture.grabFrame()
        try {
          canvas.width = shot.width
          canvas.height = shot.height
          const context = canvas.getContext('2d')
          if (!context || !shot.width || !shot.height) throw new Error()
          context.drawImage(shot, 0, 0)
          return canvas
        } finally {
          shot.close()
        }
      }
      video.muted = true
      video.playsInline = true
      video.srcObject = new MediaStream([track])
      await video.play()
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const ctx = canvas.getContext('2d')
      if (!ctx || !canvas.width || !canvas.height) throw new Error()
      ctx.drawImage(video, 0, 0)
      return canvas
    }
    const canvas = await Promise.race([
      bitmap(),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error()), 6000)
      }),
    ])
    return asImage(canvas)
  } finally {
    window.clearTimeout(timer)
    for (const track of stream.getTracks()) track.stop()
    video.srcObject = null
  }
}

export async function markScreenshot(image: PreparedImage, box?: Box) {
  if (!box) return image
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const img = new Image()
  img.src = image.dataUrl
  await img.decode()
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('此浏览器无法标记截图。')
  ctx.drawImage(img, 0, 0)
  ctx.strokeStyle = '#e11d48'
  ctx.lineWidth = Math.max(3, image.width / 250)
  ctx.strokeRect(box.x * image.width, box.y * image.height, box.w * image.width, box.h * image.height)
  return asImage(canvas)
}
