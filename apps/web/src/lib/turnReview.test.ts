import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentItem, GitStatusResponse } from '@aiveos/protocol'
import { latestTurnItems, turnReview } from './turnReview'
import { previewPixelRatio } from './preview'
import { serviceKey } from './previewServices'
import { capturePreview, feedbackLocation } from './previewFeedback'
import {
  clearCommitRequests,
  requestCommitTitle,
  commitTitleFor,
  collectCommitTitle,
  dismissCommitTitle,
} from './commitSuggestion'
import {
  clearPendingInserts,
  requestComposerInsert,
  subscribeComposerInsert,
  type ComposerInsertPayload,
} from './composerBridge'
import { MAX_IMAGES } from './image'

afterEach(() => {
  clearCommitRequests()
  clearPendingInserts()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const status: GitStatusResponse = {
  repoRoot: '/project',
  branch: 'main',
  isRepo: true,
  files: [],
  stagedRevision: 'one',
  ahead: 0,
  behind: 0,
  upstream: null,
}
const message = (role: 'assistant' | 'user', text: string): AgentItem => ({ kind: 'message', role, text, id: role })
describe('turn review', () => {
  it('isolates the last indexed turn on reload, omitting failed edits and user links', () => {
    const items: AgentItem[] = [
      { kind: 'message', id: 'old', role: 'assistant', text: 'http://localhost:3000' },
      message('user', 'http://localhost:4000'),
      { kind: 'fileChange', id: '1', status: 'failed', changes: [{ path: 'failed', diff: '', kind: 'update' }] },
      {
        kind: 'fileChange',
        id: '2',
        status: 'done',
        changes: [
          { path: 'a', diff: '', kind: 'update' },
          { path: 'a', diff: '', kind: 'update' },
        ],
      },
      message('assistant', '已完成'),
    ]
    const turn = latestTurnItems(items, null, (id) => (id === 'old' ? 'previous' : 'now'))
    expect(turnReview(turn)).toMatchObject({ target: undefined, files: ['a'], passed: 0 })
    expect(latestTurnItems(items, 'missing', () => undefined)).toEqual([])
  })
  it('reports only observed direct command results', () => {
    const cmd = (command: string, exitCode?: number): AgentItem => ({
      kind: 'command',
      command,
      exitCode,
      status: 'done',
      id: command,
      output: '',
    })
    const review = turnReview([
      cmd('npm test', 0),
      cmd('npx vitest run', 1),
      cmd('pytest'),
      cmd('echo npm test', 0),
      cmd('npm test || true', 0),
      message('assistant', 'http://localhost:5173/demo'),
    ])
    expect(review).toMatchObject({ passed: 1, failed: 1, unknown: 1, target: 'http://localhost:5173/demo' })
  })
  it('requires the exact delivered prompt, matching runner, thread, branch, repository and staged content', () => {
    const prompt = requestCommitTitle('local', status, '+code\n')
    const items = [message('user', prompt.text.trim()), message('assistant', 'fix: 修复金额')]
    expect(collectCommitTitle('local', 't', items)).toBeUndefined()
    prompt.onInsert('t')
    expect(collectCommitTitle('other', 't', items)).toBeUndefined()
    expect(collectCommitTitle('local', 'wrong', items)).toBeUndefined()
    expect(collectCommitTitle('local', 't', [message('user', '其他请求'), items[1]])).toBeUndefined()
    expect(collectCommitTitle('local', 't', [items[0], message('assistant', '标题\n附注')])).toBeUndefined()
    expect(collectCommitTitle('local', 't', items)).toBe('/project')
    expect(commitTitleFor('local', { ...status, branch: 'other' })).toBeUndefined()
    expect(commitTitleFor('local', { ...status, repoRoot: '/another' })).toBeUndefined()
    expect(commitTitleFor('local', { ...status, stagedRevision: 'two' })).toBeUndefined()
    expect(commitTitleFor('local', status, 'unrelated')).toBeUndefined()
    expect(commitTitleFor('local', status, 't')).toBe('fix: 修复金额')
    dismissCommitTitle('local', status)
    expect(commitTitleFor('local', status)).toBeUndefined()
  })
  it('expires unanswered requests and fails closed on old runners', () => {
    vi.useFakeTimers()
    for (const revision of ['one', undefined]) {
      const prompt = requestCommitTitle('local', { ...status, stagedRevision: revision }, 'patch')
      prompt.onInsert('t')
      if (revision) vi.advanceTimersByTime(16 * 60 * 1000)
      expect(
        collectCommitTitle('local', 't', [message('user', prompt.text), message('assistant', 'test')]),
      ).toBeUndefined()
    }
  })
})
describe('preview feedback', () => {
  it('keeps query strings, fragments, and mount secrets out of the draft', () => {
    expect(feedbackLocation('5173/details?token=secret#hash')).toBe('http://localhost:5173/details')
    expect(feedbackLocation('5173/api/preview-app/' + 'a'.repeat(48) + '/orders')).toBe('http://localhost:5173/orders')
    expect(feedbackLocation('http://external.test:5173')).toBe('预览页面')
  })
  it('never uses an uncropped display stream and stops all tracks on failure', async () => {
    const stop = vi.fn()
    const track = { stop, getSettings: () => ({ displaySurface: 'monitor' }), cropTo: vi.fn() }
    vi.stubGlobal('CropTarget', { fromElement: vi.fn() })
    vi.stubGlobal('navigator', {
      mediaDevices: { getDisplayMedia: async () => ({ getVideoTracks: () => [track], getTracks: () => [track] }) },
    })
    vi.stubGlobal('document', { createElement: () => ({}) })
    vi.stubGlobal('window', { clearTimeout })
    await expect(capturePreview({ isConnected: true } as HTMLIFrameElement)).rejects.toThrow('当前标签页')
    expect(track.cropTo).not.toHaveBeenCalled()
    expect(stop).toHaveBeenCalledOnce()
  })
  it('shares favorites across one project only and compensates only verified viewport mismatches', () => {
    expect(serviceKey('a', { cwd: '/repo', threadId: '1' })).toBe(serviceKey('a', { cwd: '/repo', threadId: '2' }))
    expect(serviceKey('a', { cwd: '/repo' })).not.toBe(serviceKey('b', { cwd: '/repo' }))
    expect(serviceKey('a', { cwd: '/repo' })).not.toBe(serviceKey('a', { cwd: '/other' }))
    expect(previewPixelRatio(390, 795, 130, 265, 3)).toBe(3)
    expect(previewPixelRatio(390, 795, 390, 795, 3)).toBe(1)
    expect(previewPixelRatio(390, 795, 130, 795, 3)).toBe(1)
    expect(previewPixelRatio(390, 795, 1, 1, 3)).toBe(1)
  })
  it('queues feedback as a scoped draft with images and a hard image limit', () => {
    const img = { dataUrl: 'data:image/jpeg;base64,abc', width: 1, height: 1, bytes: 2 }
    const payload = { runnerId: 'runner', threadId: 'thread', text: '反馈', images: [img] }
    expect(requestComposerInsert(payload)).toBe(false)
    requestComposerInsert({ ...payload, text: '说明', images: [] })
    expect(() => requestComposerInsert({ ...payload, images: Array(MAX_IMAGES).fill(img) })).toThrow('上限')
    const received: ComposerInsertPayload[] = []
    const off = subscribeComposerInsert((item) => {
      received.push(item)
      return true
    })
    off()
    expect(received).toEqual([expect.objectContaining({ ...payload, text: '反馈\n\n说明', send: false })])
  })
})
