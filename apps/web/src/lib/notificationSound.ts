/**
 * Lightweight Web Audio synthesizer for notification chimes.
 * Avoids external audio assets and respects browser autoplay unlock policies.
 */
export type NotificationToneKind = 'approval' | 'completed' | 'failed' | 'test'

interface ToneStep {
  freq: number
  start: number
  duration: number
  gain: number
  type?: OscillatorType
}

const TONES: Record<NotificationToneKind, ToneStep[]> = {
  approval: [
    { freq: 523.25, start: 0, duration: 0.13, gain: 0.12, type: 'sine' },
    { freq: 659.25, start: 0.12, duration: 0.18, gain: 0.13, type: 'sine' },
  ],
  completed: [
    { freq: 587.33, start: 0, duration: 0.11, gain: 0.1, type: 'sine' },
    { freq: 880, start: 0.09, duration: 0.16, gain: 0.09, type: 'sine' },
  ],
  failed: [
    { freq: 329.63, start: 0, duration: 0.14, gain: 0.12, type: 'triangle' },
    { freq: 246.94, start: 0.15, duration: 0.22, gain: 0.12, type: 'triangle' },
  ],
  test: [
    { freq: 523.25, start: 0, duration: 0.1, gain: 0.11, type: 'sine' },
    { freq: 659.25, start: 0.09, duration: 0.1, gain: 0.11, type: 'sine' },
    { freq: 783.99, start: 0.18, duration: 0.18, gain: 0.11, type: 'sine' },
  ],
}

let audioCtx: AudioContext | null = null
let unlockWired = false

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!audioCtx) {
    try {
      audioCtx = new Ctor()
    } catch {
      return null
    }
  }
  return audioCtx
}

export function wireAudioUnlock(): void {
  if (unlockWired || typeof window === 'undefined') return
  unlockWired = true
  const unlock = () => {
    if (audioCtx && audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {})
    }
  }
  window.addEventListener('pointerdown', unlock, { passive: true })
  window.addEventListener('keydown', unlock, { passive: true })
}

export function playNotificationTone(kind: NotificationToneKind): boolean {
  const ctx = getAudioContext()
  if (!ctx) return false
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {})
  }
  try {
    const now = ctx.currentTime
    for (const step of TONES[kind]) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = step.type ?? 'sine'
      osc.frequency.setValueAtTime(step.freq, now + step.start)
      gain.gain.setValueAtTime(0.0001, now + step.start)
      gain.gain.exponentialRampToValueAtTime(step.gain, now + step.start + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + step.start + step.duration)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + step.start)
      osc.stop(now + step.start + step.duration + 0.02)
    }
    return true
  } catch {
    return false
  }
}
