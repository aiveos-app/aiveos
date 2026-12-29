import { describe, expect, it } from 'vitest'
import {
  deriveMemoTitle,
  evaluateMemoPassphrase,
  extractMemoTags,
  memoChecklistStats,
  memoTargetKey,
  normalizeMemoPath,
  toggleMarkdownTaskLine,
} from '@aiveos/protocol/memos'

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

  it('rejects weak passphrases while allowing strong short mixed keys and 12+ char passphrases', () => {
    expect(evaluateMemoPassphrase('123456')).toMatchObject({ ok: false, issue: 'too_short' })
    expect(evaluateMemoPassphrase('12345678')).toMatchObject({ ok: false, issue: 'common_weak' })
    expect(evaluateMemoPassphrase('Password123')).toMatchObject({ ok: false, issue: 'common_weak' })
    expect(evaluateMemoPassphrase('aaaaaaaa')).toMatchObject({ ok: false, issue: 'too_repetitive' })
    expect(evaluateMemoPassphrase('12121212')).toMatchObject({ ok: false, issue: 'too_repetitive' })
    expect(evaluateMemoPassphrase('abcabcabc')).toMatchObject({ ok: false, issue: 'too_repetitive' })
    expect(evaluateMemoPassphrase('defghijk')).toMatchObject({ ok: false, issue: 'sequential_pattern' })
    expect(evaluateMemoPassphrase('19950812')).toMatchObject({ ok: false, issue: 'needs_variety' })
    expect(evaluateMemoPassphrase('mysecret')).toMatchObject({ ok: false, issue: 'needs_variety' })

    expect(evaluateMemoPassphrase('ab12cd34')).toMatchObject({ ok: true, score: 1 })
    expect(evaluateMemoPassphrase('morning coffee sky')).toMatchObject({ ok: true, score: 2 })
    expect(evaluateMemoPassphrase('Cloud-Note#2026!')).toMatchObject({ ok: true, score: 3 })
  })
})
