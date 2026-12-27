import type { AgentItem } from '@aiveos/protocol'
import { describe, expect, it } from 'vitest'
import {
  extractSessionArtifacts,
  formatArtifactApprovalPrompt,
  formatArtifactReviewPrompt,
  splitArtifactBlocks,
} from './artifacts'

describe('artifacts extraction and annotation formatting', () => {
  it('groups multi-revision plan items and AGY ArtifactMetadata writes', () => {
    const items: AgentItem[] = [
      { kind: 'plan', id: 'plan-1', text: '# 改造方案\n\n第一版计划内容' },
      { kind: 'plan', id: 'plan-2', text: '# 改造方案\n\n第二版计划内容' },
      {
        kind: 'tool',
        id: 'tool-art-1',
        name: 'write_file',
        title: 'implementation_plan.md',
        status: 'done',
        input: {
          Path: '/repo/brain/implementation_plan.md',
          Content: '# 架构升级计划\n\n## 步骤一\n重构接口',
          ArtifactMetadata: {
            Summary: '核心改造步骤',
            UserFacing: true,
            RequestFeedback: true,
          },
        },
      },
    ]

    const artifacts = extractSessionArtifacts(items)
    expect(artifacts).toHaveLength(2)

    const plan = artifacts.find((a) => a.id === 'plan:session')
    expect(plan?.revisions).toHaveLength(2)
    expect(plan?.latest.version).toBe(2)
    expect(plan?.latest.content).toContain('第二版计划内容')

    const agyDoc = artifacts.find((a) => a.path === '/repo/brain/implementation_plan.md')
    expect(agyDoc?.title).toBe('架构升级计划')
    expect(agyDoc?.summary).toBe('核心改造步骤')
    expect(agyDoc?.requiresApproval).toBe(true)
  })

  it('splits markdown into addressable blocks without breaking fenced code blocks', () => {
    const md = [
      '# 总览',
      '',
      '第一段说明文本。',
      '',
      '## 代码片段',
      '',
      '```ts',
      'const a = 1',
      '',
      'const b = 2',
      '```',
      '',
      '收尾段落。',
    ].join('\n')

    const blocks = splitArtifactBlocks(md)
    expect(blocks).toHaveLength(5)
    expect(blocks[0].heading).toBe('总览')
    expect(blocks[1].heading).toBe('总览')
    expect(blocks[2].heading).toBe('代码片段')
    expect(blocks[3].markdown).toContain('const a = 1\n\nconst b = 2')
    expect(blocks[4].heading).toBe('代码片段')
  })

  it('formats batch review and approval prompts cleanly', () => {
    const annotations = [
      {
        id: 'a1',
        blockIndex: 1,
        heading: '数据库迁移',
        quote: '直接删除旧列',
        comment: '请保留旧列并双写一个版本',
        createdAt: 1,
      },
    ]
    const review = formatArtifactReviewPrompt('架构升级计划', annotations)
    expect(review).toContain('《架构升级计划》')
    expect(review).toContain('【数据库迁移】')
    expect(review).toContain('> 直接删除旧列')
    expect(review).toContain('意见：请保留旧列并双写一个版本')

    const directApprove = formatArtifactApprovalPrompt('架构升级计划', [])
    expect(directApprove).toContain('批准按此方案开始执行')

    const approveWithNotes = formatArtifactApprovalPrompt('架构升级计划', annotations)
    expect(approveWithNotes).toContain('调整：请保留旧列并双写一个版本')
  })
})
