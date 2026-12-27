import type { AgentItem, PlanStep } from '@aiveos/protocol'
import { planUpdateSteps } from './agyToolCards'

export type ArtifactType = 'plan' | 'markdown' | 'html'

export interface ArtifactRevision {
  id: string
  version: number
  content: string
  steps?: (Omit<PlanStep, 'status'> & { status: PlanStep['status'] | 'unknown' })[]
  summary?: string
  requiresApproval?: boolean
}

export interface SessionArtifact {
  id: string
  artifactType: ArtifactType
  title: string
  path?: string
  summary?: string
  requiresApproval: boolean
  revisions: ArtifactRevision[]
  latest: ArtifactRevision
}

export interface ArtifactBlock {
  index: number
  heading?: string
  markdown: string
  plainText: string
}

export interface ArtifactAnnotation {
  id: string
  blockIndex: number
  heading?: string
  quote: string
  comment: string
  createdAt: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function fileBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  return normalized.split('/').filter(Boolean).pop() || filePath
}

function stepsToMarkdown(steps: (Omit<PlanStep, 'status'> & { status: PlanStep['status'] | 'unknown' })[]): string {
  return steps
    .map((s) => {
      const box = s.status === 'completed' ? '[x]' : s.status === 'inProgress' ? '[-]' : '[ ]'
      return `- ${box} ${s.step}`
    })
    .join('\n')
}

function extractTitleFromMarkdown(content: string, fallback: string): string {
  const match = /^#\s+(.+)$/m.exec(content)
  return match ? match[1].trim().slice(0, 80) : fallback
}

function isPlanPath(filePath: string): boolean {
  const lower = filePath.replace(/\\/g, '/').toLowerCase()
  return (
    /(?:^|\/)(?:implementation_plan|plan|walkthrough|task|design|spec|proposal)\.md$/.test(lower) ||
    lower.includes('/.claude/plans/') ||
    lower.includes('/brain/')
  )
}

function artifactTypeForPath(filePath?: string): ArtifactType {
  if (!filePath) return 'markdown'
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html'
  if (isPlanPath(lower)) return 'plan'
  return 'markdown'
}

export interface ParsedArtifactTool {
  key: string
  artifactType: ArtifactType
  title: string
  path?: string
  summary?: string
  content: string
  requiresApproval: boolean
  explicitMetadata: boolean
}

/**
 * Single source of truth for extracting an artifact descriptor from a tool call
 * (`ArtifactMetadata` writes and plan/HTML file writes). Shared by both the
 * artifact extractor and inline transcript cards so keys and titles never drift.
 */
export function parseArtifactToolItem(item: Extract<AgentItem, { kind: 'tool' }>): ParsedArtifactTool | null {
  const input = asRecord(item.input)
  if (!input) return null
  const meta = asRecord(input.ArtifactMetadata)
  const filePath = asNonEmptyString(input.Path) ?? asNonEmptyString(input.file_path) ?? asNonEmptyString(input.path)
  const content = asNonEmptyString(input.Content) ?? asNonEmptyString(input.content)
  if (!content) return null

  if (meta) {
    const type = artifactTypeForPath(filePath)
    const fallbackTitle = filePath ? fileBasename(filePath) : '交付物'
    return {
      key: filePath ? `artifact:${filePath.replace(/\\/g, '/')}` : `artifact:${item.id}`,
      artifactType: type,
      title: extractTitleFromMarkdown(content, fallbackTitle),
      path: filePath,
      summary: asNonEmptyString(meta.Summary),
      content,
      requiresApproval: meta.RequestFeedback === true || type === 'plan',
      explicitMetadata: true,
    }
  }

  if (
    (item.name === 'write_file' || item.name === 'Write') &&
    filePath &&
    (isPlanPath(filePath) || filePath.toLowerCase().endsWith('.html'))
  ) {
    const type = artifactTypeForPath(filePath)
    return {
      key: `artifact:${filePath.replace(/\\/g, '/')}`,
      artifactType: type,
      title: extractTitleFromMarkdown(content, fileBasename(filePath)),
      path: filePath,
      content,
      requiresApproval: type === 'plan',
      explicitMetadata: false,
    }
  }

  return null
}

/**
 * Derive all reviewable Artifacts & Plans from a session's transcript items and live plan steps.
 * Groups updates to the same logical artifact into versioned revisions (`v1`, `v2`, ...).
 */
export function extractSessionArtifacts(items: AgentItem[], livePlan: PlanStep[] = []): SessionArtifact[] {
  const byKey = new Map<
    string,
    {
      id: string
      artifactType: ArtifactType
      title: string
      path?: string
      summary?: string
      requiresApproval: boolean
      revisions: ArtifactRevision[]
    }
  >()

  const pushRevision = (opts: {
    key: string
    id: string
    artifactType: ArtifactType
    title: string
    path?: string
    summary?: string
    content: string
    steps?: (Omit<PlanStep, 'status'> & { status: PlanStep['status'] | 'unknown' })[]
    requiresApproval?: boolean
  }) => {
    const trimmed = opts.content.trim()
    if (!trimmed && !opts.steps?.length) return
    const existing = byKey.get(opts.key)
    const content = trimmed || (opts.steps ? stepsToMarkdown(opts.steps) : '')
    if (existing) {
      const prev = existing.revisions.at(-1)
      if (prev && prev.content === content && JSON.stringify(prev.steps) === JSON.stringify(opts.steps)) {
        if (opts.requiresApproval) existing.requiresApproval = true
        return
      }
      existing.title = opts.title || existing.title
      if (opts.summary) existing.summary = opts.summary
      if (opts.requiresApproval) existing.requiresApproval = true
      existing.revisions.push({
        id: opts.id,
        version: existing.revisions.length + 1,
        content,
        steps: opts.steps,
        summary: opts.summary,
        requiresApproval: opts.requiresApproval,
      })
      return
    }
    byKey.set(opts.key, {
      id: opts.key,
      artifactType: opts.artifactType,
      title: opts.title,
      path: opts.path,
      summary: opts.summary,
      requiresApproval: Boolean(opts.requiresApproval),
      revisions: [
        {
          id: opts.id,
          version: 1,
          content,
          steps: opts.steps,
          summary: opts.summary,
          requiresApproval: opts.requiresApproval,
        },
      ],
    })
  }

  for (const item of items) {
    if (item.kind === 'plan' && item.text.trim()) {
      pushRevision({
        key: 'plan:session',
        id: item.id,
        artifactType: 'plan',
        title: extractTitleFromMarkdown(item.text, '执行计划'),
        content: item.text,
        requiresApproval: true,
      })
      continue
    }

    if (item.kind === 'tool') {
      if (item.name === 'update_steps') {
        const steps = planUpdateSteps(item.input)
        if (steps.length > 0) {
          pushRevision({
            key: 'plan:steps',
            id: item.id,
            artifactType: 'plan',
            title: '执行计划清单',
            content: stepsToMarkdown(steps),
            steps,
            requiresApproval: true,
          })
        }
        continue
      }

      const parsed = parseArtifactToolItem(item)
      if (parsed) {
        pushRevision({
          key: parsed.key,
          id: item.id,
          artifactType: parsed.artifactType,
          title: parsed.title,
          path: parsed.path,
          summary: parsed.summary,
          content: parsed.content,
          requiresApproval: parsed.requiresApproval,
        })
      }
    }
  }

  if (livePlan.length > 0) {
    const key = byKey.has('plan:steps') ? 'plan:steps' : 'plan:live'
    pushRevision({
      key,
      id: 'live-plan',
      artifactType: 'plan',
      title: '执行计划清单',
      content: stepsToMarkdown(livePlan),
      steps: livePlan,
      requiresApproval: true,
    })
  }

  return [...byKey.values()].map((entry) => ({
    ...entry,
    latest: entry.revisions[entry.revisions.length - 1],
  }))
}

/**
 * Split Markdown into stable addressable blocks (headings, paragraphs, lists, fenced code blocks)
 * so text selections and paragraph annotations remain anchored cleanly.
 */
export function splitArtifactBlocks(markdown: string): ArtifactBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: ArtifactBlock[] = []
  let current: string[] = []
  let inFence = false
  let fenceMarker = ''
  let activeHeading: string | undefined

  const flush = () => {
    const raw = current.join('\n').trim()
    current = []
    if (!raw) return
    const headingMatch = /^#{1,6}\s+(.+)$/.exec(raw)
    if (headingMatch && !raw.includes('\n')) {
      activeHeading = headingMatch[1].trim()
    }
    const plainText = raw
      .replace(/```[\s\S]*?```/g, (block) => block.replace(/^```[^\n]*\n?|\n?```$/g, ''))
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/[*_`~]/g, '')
      .trim()
    blocks.push({
      index: blocks.length,
      heading: activeHeading,
      markdown: raw,
      plainText,
    })
  }

  for (const line of lines) {
    const trimmed = line.trim()
    const fence = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fence) {
      if (!inFence) {
        if (current.length > 0) flush()
        inFence = true
        fenceMarker = fence[1][0]
        current.push(line)
      } else if (trimmed.startsWith(fenceMarker.repeat(3))) {
        current.push(line)
        inFence = false
        fenceMarker = ''
        flush()
      } else {
        current.push(line)
      }
      continue
    }

    if (inFence) {
      current.push(line)
      continue
    }

    if (/^#{1,6}\s+/.test(trimmed)) {
      flush()
      current.push(line)
      flush()
      continue
    }

    if (trimmed === '') {
      flush()
      continue
    }

    current.push(line)
  }
  flush()

  return blocks
}

export function formatArtifactReviewPrompt(title: string, annotations: ArtifactAnnotation[]): string {
  const lines = [`请根据以下针对《${title}》的批注意见修订方案：`, '']
  annotations.forEach((ann, idx) => {
    const section = ann.heading ? `【${ann.heading}】` : `第 ${ann.blockIndex + 1} 段`
    lines.push(`${idx + 1}. ${section}`)
    const excerpt = ann.quote.trim().slice(0, 260)
    if (excerpt) {
      for (const quoteLine of excerpt.split('\n')) {
        lines.push(`   > ${quoteLine}`)
      }
    }
    lines.push(`   意见：${ann.comment.trim()}`)
    lines.push('')
  })
  return lines.join('\n').trim()
}

export function formatArtifactApprovalPrompt(title: string, annotations: ArtifactAnnotation[]): string {
  if (annotations.length === 0) {
    return `已审阅《${title}》，批准按此方案开始执行。`
  }
  const lines = [`已审阅《${title}》，请结合以下调整意见直接开始执行：`, '']
  annotations.forEach((ann, idx) => {
    const section = ann.heading ? `【${ann.heading}】` : `第 ${ann.blockIndex + 1} 段`
    lines.push(`${idx + 1}. ${section}`)
    const excerpt = ann.quote.trim().slice(0, 200)
    if (excerpt) lines.push(`   > ${excerpt.replace(/\n+/g, ' ')}`)
    lines.push(`   调整：${ann.comment.trim()}`)
  })
  return lines.join('\n')
}
