import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaults, readAppearance, storageKey, validateWallpaper } from './wallpaper'

describe('desktop workbench appearance', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('leaves the existing workbench alone until explicitly enabled', () => {
    expect(defaults.enabled).toBe(false)
    for (const value of [null, 'invalid', '{"enabled":"false"}', '{"scene":"mist"}']) {
      vi.stubGlobal('localStorage', { getItem: () => value })
      expect(readAppearance()).toEqual(defaults)
    }
  })

  it('bounds stored values and ignores unexpected wallpaper sources', () => {
    const saved = { enabled: true, scene: 'https://example.invalid', shade: 1000, glass: -4, blur: 2.75, paused: 'yes' }
    const getItem = vi.fn(() => JSON.stringify(saved))
    vi.stubGlobal('localStorage', { getItem })
    expect(readAppearance()).toEqual({ ...defaults, enabled: true, shade: 90, glass: 15, blur: 3 })
    expect(getItem).toHaveBeenCalledWith(storageKey)
  })

  it('does not accept scripts or oversized blobs as wallpapers', async () => {
    await expect(validateWallpaper(new File(['<svg/>'], 'scene.svg', { type: 'image/svg+xml' }))).rejects.toThrow()
    const large = new File([], 'loop.mp4', { type: 'video/mp4' })
    Object.defineProperty(large, 'size', { value: 128 * 1024 ** 2 + 1 })
    await expect(validateWallpaper(large)).rejects.toThrow(/128 MB/)
  })
})
