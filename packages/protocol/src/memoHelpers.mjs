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

function stripInlineMarkdown(line) {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s+/, '')
    .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~|\*|_)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function summarizeMemo(item) {
  const title = deriveMemoTitle(item.content, item.title)
  const checklist = memoChecklistStats(item.content)
  const snippetLines = []
  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  let skippedFirst = Boolean(item.title?.trim())

  for (const rawLine of item.content.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    const fence = FENCE_RE.exec(trimmed)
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
    if (inFence || !trimmed) continue
    if (!skippedFirst) {
      skippedFirst = true
      continue
    }
    const clean = stripInlineMarkdown(trimmed)
    if (clean) {
      snippetLines.push(clean)
      if (snippetLines.length >= 2) break
    }
  }

  const snippet = snippetLines.join(' · ').slice(0, 140)
  return {
    id: item.id,
    target: item.target,
    targetKey: item.targetKey,
    ...(item.targetSnapshot ? { targetSnapshot: item.targetSnapshot } : {}),
    title,
    ...(item.title ? { explicitTitle: item.title } : {}),
    snippet,
    checklist,
    tags: item.tags,
    pinned: item.pinned,
    done: item.done,
    version: item.version,
    syncSeq: item.syncSeq ?? 0,
    deletedAt: item.deletedAt ?? null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  }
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

const COMMON_WEAK_PASSPHRASES = new Set([
  'password',
  'password1',
  'password123',
  'passw0rd',
  'p@ssword',
  'p@ssw0rd',
  '12345678',
  '123456789',
  '1234567890',
  '01234567',
  '012345678',
  '0123456789',
  '87654321',
  '98765432',
  '987654321',
  '00000000',
  '11111111',
  '22222222',
  '66666666',
  '88888888',
  '99999999',
  '11223344',
  '12341234',
  '12344321',
  '12312312',
  '11112222',
  '00001111',
  '66668888',
  '52013140',
  '13145200',
  'qwertyui',
  'qwertyuiop',
  'qwerty123',
  'qwerty1234',
  'asdfghjk',
  'asdfghjkl',
  'zxcvbnm1',
  '1qaz2wsx',
  'qazwsxedc',
  '1q2w3e4r',
  '1q2w3e4r5t',
  'abc12345',
  'abcd1234',
  'a1234567',
  'a12345678',
  'aa123456',
  'admin123',
  'admin1234',
  'root1234',
  'test1234',
  'user1234',
  'guest123',
  'pass1234',
  'letmein1',
  'welcome1',
  'iloveyou',
  'sunshine',
  'princess',
  'football',
  'aiveos123',
  'aiveos1234',
  'vibemobile',
])

const SEQUENTIAL_TRACKS = [
  '01234567890123456789',
  '98765432109876543210',
  'abcdefghijklmnopqrstuvwxyz',
  'zyxwvutsrqponmlkjihgfedcba',
  'qwertyuiopasdfghjklzxcvbnm',
  'mnbvcxzlkjhgfdsapoiuytrewq',
]

export function evaluateMemoPassphrase(raw) {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (value.length < 8) return { ok: false, score: 0, issue: 'too_short' }
  if (value.length > 256) return { ok: false, score: 0, issue: 'too_long' }

  const lower = value.toLocaleLowerCase('en-US')
  if (COMMON_WEAK_PASSPHRASES.has(lower)) return { ok: false, score: 0, issue: 'common_weak' }
  if (new Set([...lower]).size < 3 || /^(.{1,4})\1+$/.test(lower)) {
    return { ok: false, score: 0, issue: 'too_repetitive' }
  }
  if (SEQUENTIAL_TRACKS.some((track) => track.includes(lower))) {
    return { ok: false, score: 0, issue: 'sequential_pattern' }
  }

  let classes = 0
  if (/[a-z]/.test(value)) classes += 1
  if (/[A-Z]/.test(value)) classes += 1
  if (/[0-9]/.test(value)) classes += 1
  if (/[^a-zA-Z0-9\s\P{ASCII}]/u.test(value)) classes += 1
  if (/\P{ASCII}/u.test(value)) classes += 1

  if (value.length < 12 && classes < 2) {
    return { ok: false, score: 0, issue: 'needs_variety' }
  }

  let score = 1
  if ((value.length >= 10 && classes >= 3) || (value.length >= 12 && classes >= 2) || value.length >= 14) {
    score = 2
  }
  if ((value.length >= 12 && classes >= 3) || (value.length >= 16 && classes >= 2) || value.length >= 20) {
    score = 3
  }
  return { ok: true, score }
}

// Fixed field order across the browser and Hub. A proof authorizes exactly one envelope change or unlock.
export function memoProofMessage(nonce, next) {
  const fields = next ? [next.v, next.vaultId, next.publicKey, next.salt, next.passWrap, next.recoveryWrap] : null
  return JSON.stringify(['aiveos-memos:proof:v1', nonce, fields])
}
