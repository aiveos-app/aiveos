import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import CodexGlobalSection, { formatGlobalEntrySubtitle } from './CodexGlobalSection'

it('lists global documents, MCP, plugins and hooks with the runner scope visible', () => {
  const html = renderToStaticMarkup(<CodexGlobalSection />)
  expect(html).toContain('Codex 全局设置')
  expect(html).toContain('>全局设置</h2>')
  expect(html).toContain('固定规则')
  expect(html).toContain('Skills')
  expect(html).toContain('记忆')
  expect(html).toContain('MCP 服务')
  expect(html).toContain('插件')
  expect(html).toContain('Hooks')
  expect(html).toContain('当前执行机')
  expect(html).toContain('可复用的工作流')
})

it('omits redundant relativePath when it matches the entry title', () => {
  expect(
    formatGlobalEntrySubtitle({
      source: '个人规则（~/.gemini）',
      title: 'AGENTS.md',
      relativePath: 'AGENTS.md',
      exists: false,
    }),
  ).toBe('个人规则（~/.gemini） · 尚未创建')
  expect(
    formatGlobalEntrySubtitle({
      source: '共享技能',
      title: 'release-check',
      relativePath: 'release-check/SKILL.md',
      exists: true,
    }),
  ).toBe('共享技能 · release-check/SKILL.md')
})
