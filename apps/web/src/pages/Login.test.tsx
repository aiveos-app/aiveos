import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import Login, { isQrChallengeActive, qrRemainingSeconds } from './Login'

describe('Login QR polling stability', () => {
  it('keeps qrActive strictly boolean true across every 1s countdown tick until expiry', () => {
    const start = 1_700_000_000_000
    const challenge = { expiresAt: start + 60_000 }

    const activeStates: boolean[] = []
    for (let sec = 0; sec < 60; sec++) {
      const now = start + sec * 1000
      expect(qrRemainingSeconds(challenge, now)).toBe(60 - sec)
      activeStates.push(isQrChallengeActive(challenge, now))
    }
    expect(activeStates.every((v) => v === true)).toBe(true)

    // At and after expiry, qrActive flips to false.
    expect(qrRemainingSeconds(challenge, start + 60_000)).toBe(0)
    expect(isQrChallengeActive(challenge, start + 60_000)).toBe(false)
    expect(isQrChallengeActive(challenge, start + 61_000)).toBe(false)
    expect(isQrChallengeActive(null, start)).toBe(false)
  })

  it('renders the PIN and QR login tabs cleanly', () => {
    const html = renderToStaticMarkup(<Login onSuccess={() => {}} />)
    expect(html).toContain('PIN 登录')
    expect(html).toContain('手机扫码登录')
  })
})
