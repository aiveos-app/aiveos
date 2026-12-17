import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, it, expect, vi } from 'vitest'
import { SessionColors } from './sessionColors.js'

const directory = mkdtempSync(path.join(tmpdir(), 'aiveos-colors-'))
afterEach(() => rmSync(directory, { recursive: true, force: true }))

it('persists only preset colors and broadcasts committed changes', () => {
  const colors = new SessionColors(directory)
  colors.onChange = vi.fn()
  colors.set('shared', 'purple')
  colors.set('shared', 'purple')
  expect(() => colors.set('shared', 'bad' as never)).toThrow()
  expect(colors.onChange).toHaveBeenCalledTimes(1)
  const restored = new SessionColors(directory)
  expect(restored.snapshot()).toEqual({ shared: 'purple' })
  restored.set('shared', null)
  expect(new SessionColors(directory).snapshot()).toEqual({})
})

it('keeps damaged preferences intact without breaking startup', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'aiveos-invalid-')), 'session-colors.json')
  try {
    writeFileSync(file, '{')
    const colors = new SessionColors(path.dirname(file))
    expect(() => colors.set('id', 'blue')).toThrow()
    expect(readFileSync(file, 'utf8')).toBe('{')
  } finally {
    rmSync(path.dirname(file), { recursive: true, force: true })
  }
})
