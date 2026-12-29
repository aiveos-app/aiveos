const FENCE_RE = /^\s*(`{3,}|~{3,})/
const TASK_LINE_RE = /^(\s*[-*+]\s+\[)([ xX])(\]\s+.*)$/
const TAG_RE = /(?:^|[\s(（[【,，;；])#([\p{L}\p{N}_/-]{1,32})/gu

export function normalizeMemoPath(value) {
  const normalized = value.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!normalized && value.trim().startsWith('/')) return '/'
  return normalized.toLocaleLowerCase('en-US')
}

export function memoTargetKey(target) {
  switch (target.type) {
    case 'global':
      return 'global'
    case 'runner':
      return `runner:${target.runnerId}`
    case 'project':
      return `project:${target.runnerId}:${normalizeMemoPath(target.projectPath)}`
    case 'session':
      return `session:${target.runnerId}:${target.sessionId}`
  }
}

export function extractMemoTags(content) {
  const tags = new Set()
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  for (const line of content.split(/\r?\n/)) {
    const fence = FENCE_RE.exec(line)
    if (fence) {
      const marker = fence[1]
      if (!inFence) {
        inFence = true
        fenceChar = marker[0]
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false
      }
      continue
    }
    if (inFence) continue
    const cleaned = line.replace(/`[^`]*`/g, ' ')
    for (const match of cleaned.matchAll(TAG_RE)) {
      const raw = match[1].toLocaleLowerCase('en-US')
      if (/^[0-9a-f]{3}([0-9a-f]{3})?$/.test(raw)) continue
      tags.add(raw)
      if (tags.size >= 20) return [...tags]
    }
  }
  return [...tags]
}

export function deriveMemoTitle(content, explicitTitle) {
  const trimmedExplicit = explicitTitle?.trim()
  if (trimmedExplicit) return trimmedExplicit.slice(0, 120)
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || FENCE_RE.test(line)) continue
    const cleaned = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^>\s+/, '')
      .replace(/[*_`~]/g, '')
      .trim()
    if (cleaned) return cleaned.slice(0, 120)
  }
  return '未命名备忘'
}

export function memoChecklistStats(content) {
  let total = 0
  let checked = 0
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  for (const line of content.split(/\r?\n/)) {
    const fence = FENCE_RE.exec(line)
    if (fence) {
      const marker = fence[1]
      if (!inFence) {
        inFence = true
        fenceChar = marker[0]
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false
      }
      continue
    }
    if (inFence) continue
    const match = TASK_LINE_RE.exec(line)
    if (match) {
      total += 1
      if (match[2] !== ' ') checked += 1
    }
  }
  return { total, checked }
}

export function toggleMarkdownTaskLine(content, taskIndex) {
  if (taskIndex < 0) return content
  const lines = content.split('\n')
  let seen = 0
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const hasCr = raw.endsWith('\r')
    const line = hasCr ? raw.slice(0, -1) : raw
    const fence = FENCE_RE.exec(line)
    if (fence) {
      const marker = fence[1]
      if (!inFence) {
        inFence = true
        fenceChar = marker[0]
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false
      }
      continue
    }
    if (inFence) continue
    const match = TASK_LINE_RE.exec(line)
    if (match) {
      if (seen === taskIndex) {
        const nextMark = match[2] === ' ' ? 'x' : ' '
        lines[i] = `${match[1]}${nextMark}${match[3]}${hasCr ? '\r' : ''}`
        return lines.join('\n')
      }
      seen += 1
    }
  }
  return content
}
