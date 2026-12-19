import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionFavorites } from './sessionFavorites.js'

const dirs: string[] = []

afterEach(async () => {
  while (dirs.length) {
    await fs.rm(dirs.pop()!, { recursive: true, force: true }).catch(() => {})
  }
})

describe('SessionFavorites', () => {
  it('persists favorites across restarts, updates titles, and removes entries', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiveos-favorites-'))
    dirs.push(dir)

    const store = new SessionFavorites(dir)
    const onChange = vi.fn()
    store.onChange = onChange

    const saved = store.set('thread-1', {
      provider: 'codex',
      title: 'Fix login',
      cwd: '/repo/app',
      model: 'gpt-5',
      createdAt: 1000,
      updatedAt: 2000,
    })
    expect(saved?.id).toBe('thread-1')
    expect(onChange).toHaveBeenCalledWith('thread-1', expect.objectContaining({ id: 'thread-1', title: 'Fix login' }))

    store.updateTitle('thread-1', 'Fix login flow')
    expect(store.snapshot()[0]?.title).toBe('Fix login flow')

    // Reload from disk
    const reloaded = new SessionFavorites(dir)
    expect(reloaded.snapshot()).toHaveLength(1)
    expect(reloaded.snapshot()[0]).toMatchObject({
      id: 'thread-1',
      provider: 'codex',
      title: 'Fix login flow',
      cwd: '/repo/app',
    })

    reloaded.set('thread-1', null)
    expect(reloaded.snapshot()).toEqual([])
    expect(new SessionFavorites(dir).snapshot()).toEqual([])
  })

  it('refuses to overwrite a corrupted favorites file', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiveos-favorites-corrupt-'))
    dirs.push(dir)
    await fs.writeFile(path.join(dir, 'session-favorites.json'), '{not json', 'utf8')

    const store = new SessionFavorites(dir)
    expect(store.snapshot()).toEqual([])
    expect(() => store.set('t1', { provider: 'claude', title: 'x', createdAt: 1, updatedAt: 1 })).toThrow(
      'Session favorites unavailable',
    )
  })
})
