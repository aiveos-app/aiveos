import type { SessionSummary } from '@aiveos/protocol'
import { describe, expect, it } from 'vitest'
import { groupSessionsByWorkspace, isBotWorkspaceCwd, sessionBaseDir, sidebarSessionTitle } from './desktopSessions'

function session(id: string, cwd: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    cwd,
    provider: 'codex',
    title: id,
    preview: '',
    status: 'idle',
    needsAttention: false,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

describe('desktop session groups', () => {
  it('merges equivalent Windows directories across providers, but keeps Linux paths case-sensitive', () => {
    const groups = groupSessionsByWorkspace([
      session('1', 'D:\\Code\\app\\'),
      session('2', 'd:/code/app', { provider: 'claude' }),
      session('3', '/workspace/nb'),
      session('4', '/workspace/NB', { provider: 'antigravity' }),
      session('5', ''),
    ])
    expect(groups.map((group) => group.sessions.map((item) => item.id))).toEqual([['1', '2'], ['3'], ['4'], ['5']])
    expect(groups[3].name).toBe('未指定工作目录')
  })

  it('distinguishes directories with the same name and retains attention, running, pinned and recent priority', () => {
    const items = [
      session('recent', '/workspace/nb', { updatedAt: 100 }),
      session('pinned', '/workspace/nb', { pinned: true }),
      session('working', '/workspace/nb', { status: 'working' }),
      session('approval', '/workspace/nb', { status: 'waitingApproval' }),
      session('other', '/archive/nb', { updatedAt: 200 }),
    ]
    const groups = groupSessionsByWorkspace(items)
    expect(groups.map(({ parent }) => parent)).toEqual(['/workspace', '/archive'])
    expect(groups[0].sessions.map(({ id }) => id)).toEqual(['approval', 'working', 'pinned', 'recent'])
    expect(groups[0]).toMatchObject({ attention: 1, working: 1 })
    expect(items[0].id).toBe('recent')
  })

  it('applies a custom name to exactly one full project path and keeps the original path visible', () => {
    const oldPath = 'D:/code/vibemobile'
    const currentPath = 'D:/code/dyb/vibemobile'
    const groups = groupSessionsByWorkspace(
      [session('old', oldPath), session('new', currentPath)],
      [],
      [{ path: 'd:/CODE/dyb/vibemobile/', name: 'AiveOS 正式工程' }],
    )
    expect(groups.map(({ name, cwd, parent }) => ({ name, cwd, parent }))).toEqual([
      { name: 'vibemobile', cwd: oldPath, parent: undefined },
      { name: 'AiveOS 正式工程', cwd: currentPath, parent: currentPath },
    ])
  })

  it('renders generated titles compactly while preserving their source text', () => {
    const original = '阅读codex会话01a20710-31ad-4c11-a123-abcdef123456'
    const item = session('1', '/workspace', { title: original })
    expect(sidebarSessionTitle(item)).toBe('阅读codex会话01a20710…')
    expect(item.title).toBe(original)
    expect(sidebarSessionTitle({ ...item, title: 'General Conversation Greeting' })).toBe('日常问候')
    expect(sidebarSessionTitle({ ...item, title: 'General Conversation refactoring' })).toBe(
      'General Conversation refactoring',
    )
    expect(sidebarSessionTitle({ ...item, title: '修复\n日志解析' })).toBe('修复 日志解析')
  })

  it('extracts the basedir leaf name across POSIX, Windows, root, and empty paths', () => {
    expect(sessionBaseDir('D:\\code\\dyb\\vibemobile')).toBe('vibemobile')
    expect(sessionBaseDir('D:\\code\\dyb\\vibemobile\\')).toBe('vibemobile')
    expect(sessionBaseDir('/workspace/nb/')).toBe('nb')
    expect(sessionBaseDir('/')).toBe('/')
    expect(sessionBaseDir('D:\\')).toBe('D:')
    expect(sessionBaseDir('')).toBeUndefined()
    expect(sessionBaseDir('   ')).toBeUndefined()
    expect(sessionBaseDir(undefined)).toBeUndefined()
  })

  it('identifies isolated Bot workspace paths across POSIX and Windows state directories', () => {
    expect(isBotWorkspaceCwd('C:\\Users\\Administrator\\.aiveos\\bot-workspaces\\bot_6d7b132f0e9ed2d0')).toBe(true)
    expect(isBotWorkspaceCwd('/home/dev/.aiveos/bot-workspaces/bot_abc123/')).toBe(true)
    expect(isBotWorkspaceCwd('/home/dev/bot-workspaces/normal-project')).toBe(false)
    expect(isBotWorkspaceCwd('D:\\code\\dyb\\vibemobile')).toBe(false)
    expect(isBotWorkspaceCwd(undefined)).toBe(false)
  })
})
