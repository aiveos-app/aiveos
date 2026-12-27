import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionUnread } from './sessionUnread.js'

const dirs: string[] = []

function makeDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'aiveos-unread-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('SessionUnread', () => {
  it('persists unread session IDs across restarts and notifies listeners', () => {
    const dir = makeDir()
    const changes: [string, boolean][] = []
    const snapshots: string[][] = []
    const store = new SessionUnread(dir)
    store.onChange = (id, unread) => changes.push([id, unread])
    store.onSnapshot = (ids) => snapshots.push(ids)

    expect(store.snapshot()).toEqual([])
    expect(store.set('sess-1', true)).toBe(true)
    expect(store.set('sess-1', true)).toBe(false)
    expect(store.set('sess-2', true)).toBe(true)
    expect(store.has('sess-1')).toBe(true)
    expect(store.snapshot()).toEqual(['sess-1', 'sess-2'])

    const reloaded = new SessionUnread(dir)
    expect(reloaded.snapshot()).toEqual(['sess-1', 'sess-2'])

    expect(store.set('sess-1', false)).toBe(true)
    expect(store.set('sess-1', false)).toBe(false)
    expect(changes).toEqual([
      ['sess-1', true],
      ['sess-2', true],
      ['sess-1', false],
    ])

    expect(store.set('sess-3', true)).toBe(true)
    expect(store.clearAll(['sess-2'])).toEqual(['sess-3'])
    expect(store.clearAll()).toEqual([])
    expect(snapshots).toEqual([['sess-3'], []])
    expect(new SessionUnread(dir).snapshot()).toEqual([])
  })

  it('does not overwrite a corrupt preferences file on disk', () => {
    const dir = makeDir()
    const file = path.join(dir, 'session-unread.json')
    writeFileSync(file, '{not-json', 'utf8')
    const onChange = vi.fn()
    const store = new SessionUnread(dir)
    store.onChange = onChange

    expect(store.snapshot()).toEqual([])
    expect(store.set('sess-1', true)).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
  })
})
