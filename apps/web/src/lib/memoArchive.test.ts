import { BlobReader, BlobWriter, configure, ZipReader, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import { describe, expect, it } from 'vitest'
import { processMemoArchive } from './memoArchive'
import { backupHeader, memoBackupBatches } from './memoBackupFormat'

const password = 'Fixture-测试-2026'
const stamp = { exportedAt: Date.parse('2026-12-31T22:30:15Z'), webVersion: '0.9.123' }
const memo = (n: number, content: string) => ({
  id: `memo_${n.toString(16).padStart(32, '0')}`,
  target: { type: 'global' },
  title: `私人标题 ${n}`,
  content,
  pinned: true,
  createdAt: 1000,
  updatedAt: 2000,
})
const first = memo(1, '\uFEFF# 笔记\r\n\r\n- [ ] check\n```js\nconsole.log(1)\n```\n')
const second = memo(2, '')
const firstPath = `data/${first.id}.md`
const secondPath = `data/${second.id}.md`

async function pack(items: ReturnType<typeof memo>[]) {
  const blob = new Blob([backupHeader(items.length), ...items.map((item) => `${JSON.stringify(item)}\n`)])
  const result = await processMemoArchive({ kind: 'export', password, blob, stamp })
  if ('error' in result) throw new Error(result.error)
  return result.blob
}

function unpack(blob: Blob) {
  return processMemoArchive({ kind: 'import', password, blob })
}

async function zipFiles(files: Record<string, string>, mode: 'aes' | 'plain' | 'weak' = 'aes') {
  const writer = new ZipWriter(new BlobWriter(), {
    useWebWorkers: false,
    password: mode === 'plain' ? undefined : password,
    encryptionStrength: mode === 'weak' ? 1 : 3,
  })
  for (const [name, text] of Object.entries(files)) await writer.add(name, new BlobReader(new Blob([text])))
  return writer.close()
}

async function readFiles(zip: Blob) {
  const files: Record<string, string> = {}
  const reader = new ZipReader(new BlobReader(zip), { useWebWorkers: false })
  try {
    for (const entry of await reader.getEntries()) {
      if (entry.directory) throw new Error('unexpected directory')
      expect(entry.encrypted).toBe(true)
      expect(entry.extraFieldAES?.strength).toBe(3)
      expect(entry.compressionMethod).toBe(8)
      const blob = await entry.getData(new BlobWriter(), { password, checkAuthenticationCode: true })
      files[entry.filename] = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await blob.arrayBuffer())
    }
    return files
  } finally {
    await reader.close()
  }
}

describe('encrypted memo archives', () => {
  it('keeps Markdown byte-exact and stores only metadata and body bindings in the encrypted index', async () => {
    const zip = await pack([first, second])
    const files = await readFiles(zip)
    expect(Object.keys(files).sort()).toEqual(['README.txt', firstPath, secondPath, 'index.jsonl'])
    expect(files[firstPath]).toBe(first.content)
    expect(files[secondPath]).toBe('')
    const [header, row] = files['index.jsonl']
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(header).toMatchObject({ format: 'aiveos-memos-zip-v1', count: 2, ...stamp })
    expect(row).toMatchObject({ title: first.title, id: first.id, path: firstPath, pinned: true, target: first.target })
    expect(row).not.toHaveProperty('content')
    expect(row.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(await zip.text()).not.toContain(first.title)
    const result = await unpack(zip)
    if ('error' in result) throw new Error(result.error)
    const batches = []
    for await (const batch of memoBackupBatches(result.blob)) batches.push(batch)
    expect(batches).toEqual([{ memos: [first, second], total: 2 }])
  })

  it('dates the encrypted instructions and index from the same export, without leaking credentials', async () => {
    const files = await readFiles(await pack([first]))
    const readme = files['README.txt']
    const header = JSON.parse(files['index.jsonl'].split('\n')[0])
    const time = readme.match(/导出时间\s+([\d-]+) ([\d:]+) UTC([+-]\d\d:\d\d)/)
    expect(time).toBeTruthy()
    expect(Date.parse(`${time?.[1]}T${time?.[2]}${time?.[3]}`)).toBe(header.exportedAt)
    expect(readme).toContain(header.webVersion)
    expect(readme).toContain('1 条')
    expect(readme).toContain('从备份导入')
    expect(readme).not.toContain(password)
    expect(readme).not.toContain(first.title)
  })

  it('can restore an empty vault and uses the bundled codec without native compression', async () => {
    configure({ useCompressionStream: false })
    try {
      const empty = await pack([])
      expect(Object.keys(await readFiles(empty)).sort()).toEqual(['README.txt', 'index.jsonl'])
      expect(await unpack(empty)).toHaveProperty('blob')
      const zip = await pack([memo(1, 'x'.repeat(65536))])
      expect(zip.size).toBeLessThan(4096)
      expect(await unpack(zip)).toHaveProperty('blob')
    } finally {
      configure({ useCompressionStream: true })
    }
  })

  it('rejects plaintext, weak encryption, legacy payloads and undeclared entries', async () => {
    const valid = { 'index.jsonl': backupHeader(0) }
    for (const mode of ['plain', 'weak'] as const) {
      expect(await unpack(await zipFiles(valid, mode))).toHaveProperty('error')
    }
    const invalid: Record<string, string>[] = [
      { 'memos.jsonl': backupHeader(0) },
      { ...valid, 'data/extra.md': 'extra' },
      { ...valid, [firstPath]: first.content },
      { 'index.jsonl': backupHeader(1) },
      { 'index.jsonl': backupHeader(50001) },
      { ...valid, [firstPath]: 'x'.repeat(65537) },
    ]
    for (const files of invalid) {
      expect(await unpack(await zipFiles(files))).toHaveProperty('error')
    }
    expect(await unpack(new Blob(['{}']))).toHaveProperty('error')
  })

  it('rejects missing, swapped, corrupted and truncated notes before reporting a successful restore', async () => {
    const zip = await pack([first, second])
    const files = await readFiles(zip)
    expect(
      await unpack(await zipFiles({ 'index.jsonl': files['index.jsonl'], [firstPath]: first.content })),
    ).toHaveProperty('error')
    expect(
      await unpack(await zipFiles({ ...files, [firstPath]: second.content, [secondPath]: first.content })),
    ).toHaveProperty('error')
    const bytes = new Uint8Array(await zip.arrayBuffer())
    const local = new DataView(bytes.buffer)
    const dataStart = 30 + local.getUint16(26, true) + local.getUint16(28, true)
    bytes[dataStart + 20] ^= 1
    expect(await unpack(new Blob([bytes]))).toHaveProperty('error')
    expect(await unpack(zip.slice(0, -10))).toHaveProperty('error')
  })

  it('reports bounded batches for 230 records, and rejects invalid paths or mismatched counts', async () => {
    const result = await unpack(await pack(Array.from({ length: 230 }, (_, i) => memo(i, `笔记 ${i}`))))
    if ('error' in result) throw new Error(result.error)
    const sizes = []
    for await (const batch of memoBackupBatches(result.blob)) sizes.push(batch.memos.length)
    expect(sizes).toEqual([100, 100, 30])
    await expect(pack([{ ...first, id: '../readme' }])).rejects.toThrow()
    const blob = new Blob([backupHeader(2), JSON.stringify(first)])
    await expect(processMemoArchive({ kind: 'export', blob, password, stamp })).rejects.toThrow()
  }, 15000)
})
