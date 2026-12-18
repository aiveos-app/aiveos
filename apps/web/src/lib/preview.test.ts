import { describe, expect, it } from 'vitest'
import { clearPreviewHistory, findPreviewLink, previewTarget, rememberService, services } from './preview'
import { parseDiffLines } from '../components/DiffView'

describe('workspace review and preview', () => {
  it('parses only local HTTP development addresses, including deep links', () => {
    expect(previewTarget('5173/orders?q=1#receipt')).toEqual({ port: 5173, path: '/orders?q=1#receipt' })
    expect(previewTarget('http://127.0.0.1:4100')).toEqual({ port: 4100, path: '/' })
    expect(previewTarget('http://[::1]:5173/app')).toEqual({ port: 5173, path: '/app', ipv6: true })
    expect(previewTarget('localhost:3001')).toEqual({ port: 3001, path: '/' })
    for (const text of [
      '22',
      '1023',
      '65536',
      'https://localhost:3000',
      'http://outside.test:5173',
      'http://localhost:8080@outside.test',
      '3000//outside.test',
      '3000/\\host',
    ])
      expect(previewTarget(text)).toBeNull()
    expect(findPreviewLink('Local http://localhost:5173/orders?item=3。')).toBe('http://localhost:5173/orders?item=3')
    expect(findPreviewLink('http://localhost:123456')).toBeUndefined()
  })
  it('separates recent suggestions by runner and chat and clears them at logout', () => {
    const source = { threadId: 'a', cwd: '/project' }
    rememberService('one', source, 5173)
    rememberService('one', source, 5173)
    expect(services('one', source)).toEqual([5173])
    expect(services('two', source)).toEqual([])
    expect(services('one', { ...source, threadId: 'b' })).toEqual([])
    clearPreviewHistory()
    expect(services('one', source)).toEqual([])
  })
  it('does not assign lines to no-newline markers or the final separator', () => {
    const rows = parseDiffLines('@@ -56 +56,2 @@\n-old\n\\ No newline at end of file\n+new\n+++ literal\n')
    expect(rows).toHaveLength(5)
    expect(rows[1]).toMatchObject({ kind: 'del', oldLine: 56 })
    expect(rows[2].kind).toBe('meta')
    expect(rows[3].newLine).toBe(56)
    expect(rows[4]).toMatchObject({ kind: 'add', newLine: 57 })
  })
})
