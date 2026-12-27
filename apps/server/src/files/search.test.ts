import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findWorkspaceFiles, searchWorkspaceContent } from './search.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('workspace file find & content search', () => {
  it('finds files by fuzzy/substring query and searches content with line numbers', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aiveos-search-test-'))
    tempDirs.push(root)
    await fs.mkdir(path.join(root, 'src'), { recursive: true })
    await fs.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    await fs.writeFile(path.join(root, 'src', 'hello.ts'), 'export const greeting = "Hello AiveOS"\n', 'utf8')
    await fs.writeFile(path.join(root, 'src', 'other.ts'), 'export const count = 42\n', 'utf8')
    await fs.writeFile(path.join(root, 'node_modules', 'pkg', 'index.js'), 'const greeting = "ignored"\n', 'utf8')

    const found = await findWorkspaceFiles([root], root, 'hel')
    expect(found.data.map((e) => e.relativePath)).toEqual(['src/hello.ts'])

    const searched = await searchWorkspaceContent([root], root, { query: 'greeting' })
    expect(searched.data).toHaveLength(1)
    expect(searched.data[0].relativePath).toBe('src/hello.ts')
    expect(searched.data[0].line).toBe(1)
    expect(searched.data[0].text).toContain('Hello AiveOS')

    const regexSearched = await searchWorkspaceContent([root], root, { query: 'Hello\\s+Aive\\w+', regex: true })
    expect(regexSearched.data).toHaveLength(1)
  })

  it('rejects catastrophic ReDoS and overly long regex patterns with a 400 error', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aiveos-search-redos-'))
    tempDirs.push(root)
    await fs.writeFile(path.join(root, 'sample.txt'), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaa!\n', 'utf8')

    for (const pattern of ['(a+)+$', '([a-z]+)*b', '(a{1,})+', 'a'.repeat(257)]) {
      await expect(searchWorkspaceContent([root], root, { query: pattern, regex: true })).rejects.toMatchObject({
        status: 400,
      })
    }
  })
})
