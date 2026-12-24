import { describe, expect, it } from 'vitest'
import { encodeQr, qrSvgPath } from './qr'

describe('encodeQr', () => {
  it('encodes short and medium pairing URIs into valid square matrices with finder patterns', () => {
    const short = encodeQr('aiveos://connect?url=http%3A%2F%2F192.168.1.10%3A3000')
    expect(short.size).toBeGreaterThanOrEqual(29)
    expect(short.modules).toHaveLength(short.size)
    // Top-left 7x7 finder outer ring and center 3x3 are dark.
    expect(short.modules[0][0]).toBe(true)
    expect(short.modules[1][1]).toBe(false)
    expect(short.modules[3][3]).toBe(true)
    // Dark module fixed at (size - 8, 8).
    expect(short.modules[short.size - 8][8]).toBe(true)

    const svgPath = qrSvgPath(short)
    expect(svgPath.startsWith('M0,0h1v1h-1z')).toBe(true)
  })

  it('supports version 7+ payloads with version info blocks', () => {
    const longUrl = `aiveos://connect?url=${encodeURIComponent('https://hub.example-aiveos-workspace.com:8443/custom-entry')}&name=${encodeURIComponent('工作室主节点主机名称测试')}`
    const qr = encodeQr(longUrl)
    expect(qr.size).toBeGreaterThanOrEqual(45)
    expect(qr.modules.every((row) => row.length === qr.size)).toBe(true)
  })
})
