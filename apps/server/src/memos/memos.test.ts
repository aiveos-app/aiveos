import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import {
  deriveMemoTitle,
  extractMemoTags,
  memoChecklistStats,
  memoTargetKey,
  normalizeMemoPath,
  toggleMarkdownTaskLine,
} from '@aiveos/protocol/memos'
import type { Config } from '../config.js'
import { registerMemoRoutes } from './routes.js'
import { MemoStore, MemoStoreError } from './store.js'

const TEST_CONFIG = {
  authDisabled: true,
  jwtSecret: 'test-secret',
} as unknown as Config

describe('protocol memo helpers', () => {
  it('normalizes project paths consistently across Windows and POSIX separators', () => {
    expect(normalizeMemoPath('D:\\Code\\VibeMobile\\')).toBe('d:/code/vibemobile')
    expect(normalizeMemoPath('d:/code/vibemobile///')).toBe('d:/code/vibemobile')
    expect(memoTargetKey({ type: 'project', runnerId: 'local', projectPath: 'D:\\Code\\App\\' })).toBe(
      'project:local:d:/code/app',
    )
  })

  it('extracts inline tags while ignoring code blocks, inline code, and hex colors', () => {
    const md = [
      '# Heading Should Not Be Tag',
      'Check `#inline-ignored` and color #60a5fa and #fff.',
      'Real tags: #ops #gpu/cuda #中文标签',
      '```bash',
      '# comment-inside-fence #ignored',
      '```',
    ].join('\n')
    expect(extractMemoTags(md)).toEqual(['ops', 'gpu/cuda', '中文标签'])
  })

  it('derives title from explicit title or first clean line', () => {
    expect(deriveMemoTitle('# Deploy Guide\nbody', undefined)).toBe('Deploy Guide')
    expect(deriveMemoTitle('- [ ] Check nginx config\nmore', undefined)).toBe('Check nginx config')
    expect(deriveMemoTitle('# Ignored', 'Custom Title')).toBe('Custom Title')
    expect(deriveMemoTitle('   \n  ', undefined)).toBe('未命名备忘')
  })

  it('computes checklist stats and toggles specific task lines outside code fences', () => {
    const md = ['# Plan', '- [ ] First task', '```md', '- [ ] Inside code fence', '```', '- [x] Second task'].join('\n')
    expect(memoChecklistStats(md)).toEqual({ total: 2, checked: 1 })
    const flippedFirst = toggleMarkdownTaskLine(md, 0)
    expect(flippedFirst).toContain('- [x] First task')
    expect(flippedFirst).toContain('- [ ] Inside code fence')
    const flippedSecond = toggleMarkdownTaskLine(flippedFirst, 1)
    expect(flippedSecond).toContain('- [ ] Second task')
  })
})

describe('MemoStore & routes', () => {
  const stores: MemoStore[] = []
  afterEach(() => {
    while (stores.length) stores.pop()?.close()
  })

  function createStore() {
    const store = new MemoStore()
    stores.push(store)
    return store
  }

  it('supports CRUD, polymorphic targets, index counts, search, and cascade', () => {
    const store = createStore()
    const runnerMemo = store.create({
      target: { type: 'runner', runnerId: 'gpu-1' },
      targetSnapshot: { runnerName: 'GPU Server' },
      content: '# SSH Config\nPort 2222 #ops',
    })
    const projectMemo = store.create({
      target: { type: 'project', runnerId: 'gpu-1', projectPath: 'D:\\Repo\\App\\' },
      targetSnapshot: { runnerName: 'GPU Server', projectName: 'App', projectPath: 'D:\\Repo\\App\\' },
      content: '- [ ] Run migrations #release',
      pinned: true,
    })
    const sessionMemo = store.create({
      target: { type: 'session', runnerId: 'gpu-1', sessionId: 'sess-1' },
      targetSnapshot: { sessionTitle: 'Fix Auth' },
      content: 'JWT expiry moved to 30m #auth',
    })
    store.create({
      target: { type: 'global' },
      content: 'Quick scratch note',
      done: true,
    })

    const index = store.getIndex()
    expect(index.total).toBe(4)
    expect(index.open).toBe(3)
    expect(index.byTargetKey['project:gpu-1:d:/repo/app']).toEqual({ total: 1, open: 1 })
    expect(index.byTargetKey.global).toEqual({ total: 1, open: 0 })

    // Pinned comes first
    const all = store.list()
    expect(all.total).toBe(4)
    expect(all.data[0].id).toBe(projectMemo.id)

    // Filter by tag and search query
    expect(store.list({ tag: 'ops' }).data.map((m) => m.id)).toEqual([runnerMemo.id])
    expect(store.list({ q: 'jwt' }).data.map((m) => m.id)).toEqual([sessionMemo.id])
    expect(store.list({ done: false }).total).toBe(3)

    // Cascade query resolves session -> project -> runner in one call even with different slash casing
    const cascade = store.listCascade({
      runnerId: 'gpu-1',
      projectPath: 'd:/repo/app',
      sessionId: 'sess-1',
    })
    expect(cascade.session.map((m) => m.id)).toEqual([sessionMemo.id])
    expect(cascade.project.map((m) => m.id)).toEqual([projectMemo.id])
    expect(cascade.runner.map((m) => m.id)).toEqual([runnerMemo.id])

    // Update & re-attach target
    const updated = store.update(sessionMemo.id, {
      content: 'Updated note #done',
      done: true,
      target: { type: 'runner', runnerId: 'gpu-1' },
    })
    expect(updated.done).toBe(true)
    expect(updated.targetKey).toBe('runner:gpu-1')
    expect(updated.tags).toEqual(['done'])

    // Delete
    expect(store.delete(runnerMemo.id)).toBe(true)
    expect(store.get(runnerMemo.id)).toBeUndefined()
  })

  it('rejects invalid targets and oversized content', () => {
    const store = createStore()
    expect(() => store.create({ target: { type: 'runner', runnerId: '' }, content: 'hi' })).toThrow(MemoStoreError)
    expect(() => store.create({ target: { type: 'global' }, content: 'x'.repeat(70 * 1024) })).toThrow(MemoStoreError)
  })

  it('exposes REST endpoints via registerMemoRoutes', async () => {
    const app = Fastify()
    const store = createStore()
    registerMemoRoutes(app, TEST_CONFIG, store)

    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/memos',
      payload: {
        target: { type: 'project', runnerId: 'local', projectPath: '/workspace/demo' },
        content: '# Demo\n- [ ] Task A #web',
      },
    })
    expect(createdRes.statusCode).toBe(201)
    const { memo } = createdRes.json()
    expect(memo.targetKey).toBe('project:local:/workspace/demo')

    const indexRes = await app.inject({ method: 'GET', url: '/api/memos/index' })
    expect(indexRes.statusCode).toBe(200)
    expect(indexRes.json().total).toBe(1)

    const cascadeRes = await app.inject({
      method: 'GET',
      url: '/api/memos/cascade?runnerId=local&projectPath=/workspace/demo',
    })
    expect(cascadeRes.statusCode).toBe(200)
    expect(cascadeRes.json().project).toHaveLength(1)

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/memos/${memo.id}`,
      payload: { pinned: true, title: 'Renamed Demo' },
    })
    expect(patchRes.statusCode).toBe(200)
    expect(patchRes.json().memo.pinned).toBe(true)
    expect(patchRes.json().memo.title).toBe('Renamed Demo')

    const delRes = await app.inject({ method: 'DELETE', url: `/api/memos/${memo.id}` })
    expect(delRes.statusCode).toBe(200)

    const missingRes = await app.inject({ method: 'GET', url: `/api/memos/${memo.id}` })
    expect(missingRes.statusCode).toBe(404)

    await app.close()
  })
})
