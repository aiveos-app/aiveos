import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  gitDiff,
  listDirectory,
  readFileText,
  resolveDirectory,
  resolveNativeDirectory,
  writeFileText,
  WorkspaceError,
  workspaceAccessRoots,
} from './workspace.js'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })),
  )
})

async function fixture(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aiveos-workspace-'))
  temporaryDirectories.push(root)
  await fs.mkdir(path.join(root, 'project', 'src'), { recursive: true })
  await fs.writeFile(path.join(root, 'project', 'file.txt'), 'content')
  return path.join(root, 'project')
}

describe('resolveDirectory', () => {
  it('accepts an existing subdirectory in an allowed root', async () => {
    const root = await fixture()
    await expect(resolveDirectory([root], path.join(root, 'src'))).resolves.toBe(path.join(root, 'src'))
  })

  it('uses any configured root for a working directory and file browser independent of the first root', async () => {
    const first = await fixture()
    const second = await fixture()
    const roots = [first, second]
    await expect(resolveDirectory(roots, path.join(second, 'src'))).resolves.toBe(path.join(second, 'src'))
    await expect(listDirectory(roots, second)).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'file.txt' })]),
    )
    await expect(readFileText(roots, path.join(second, 'file.txt'))).resolves.toMatchObject({ text: 'content' })
  })

  it('allows a native session using the canonical name of a configured workspace alias', async () => {
    const root = await fixture()
    const alias = path.join(path.dirname(root), 'workspace-alias')
    await fs.symlink(root, alias, 'junction')
    const nativeRoot = realpathSync.native(root)
    await expect(resolveNativeDirectory([alias], path.join(nativeRoot, 'src'))).resolves.toBe(
      path.join(nativeRoot, 'src'),
    )
    await expect(resolveNativeDirectory([alias], path.dirname(nativeRoot))).rejects.toBeInstanceOf(WorkspaceError)
  })

  it('rejects files and paths outside the allowed roots', async () => {
    const root = await fixture()
    await expect(resolveDirectory([root], path.join(root, 'file.txt'))).rejects.toMatchObject({
      status: 404,
    })
    await expect(resolveDirectory([root], path.dirname(root))).rejects.toBeInstanceOf(WorkspaceError)
  })

  it('includes mounted volumes under the operator-selected access policy', async () => {
    const first = await fixture()
    const second = await fixture()
    const roots = workspaceAccessRoots([first], true)
    expect(roots[0]).toBe(first)
    await expect(resolveDirectory(roots, second)).resolves.toBe(second)
    await expect(readFileText(roots, path.join(second, 'file.txt'))).resolves.toMatchObject({ text: 'content' })
  })
})

describe('listDirectory', () => {
  it('hides dot entries and Windows hidden attributes by default, and lists them when requested', async () => {
    const root = await fixture()
    await fs.mkdir(path.join(root, '.hidden'))
    await fs.writeFile(path.join(root, '.hidden.txt'), '')
    await fs.mkdir(path.join(root, 'node_modules'))
    const hiddenNames = ['.hidden', '.hidden.txt']
    if (process.platform === 'win32') {
      const name = '隐藏目录'
      await fs.mkdir(path.join(root, name))
      execFileSync('attrib.exe', ['+h', path.join(root, name)])
      hiddenNames.push(name)
    }
    const ordinary = (await listDirectory([root], root)).map((entry) => entry.name)
    expect(ordinary).toContain('node_modules')
    for (const name of hiddenNames) expect(ordinary).not.toContain(name)
    const all = (await listDirectory([root], root, { showHidden: true })).map((entry) => entry.name)
    expect(all).toEqual(expect.arrayContaining([...hiddenNames, 'node_modules']))
  })
})

describe('gitDiff', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })

  it('finds a nested repository and scopes the diff to the selected directory or file', async () => {
    const repo = await fixture()
    const workspace = path.dirname(repo)
    const src = path.join(repo, 'src')
    const file = path.join(src, 'a[1].txt')
    const sibling = path.join(src, 'a1.txt')
    await fs.writeFile(file, 'original\n')
    await fs.writeFile(sibling, 'original\n')
    git(repo, 'init')
    git(repo, 'add', '.')
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Initial files')
    await fs.writeFile(file, 'selected change\n')
    git(repo, 'add', 'src/a[1].txt')
    await fs.writeFile(sibling, 'sibling change\n')
    await fs.writeFile(path.join(repo, 'file.txt'), 'outside directory change\n')

    const projectDiff = await gitDiff([workspace], workspace, repo)
    expect(projectDiff).toContain('+outside directory change')
    const directoryDiff = await gitDiff([workspace], workspace, src)
    expect(directoryDiff).toContain('+selected change')
    expect(directoryDiff).toContain('+sibling change')
    expect(directoryDiff).not.toContain('outside directory change')
    const fileDiff = await gitDiff([workspace], workspace, file)
    expect(fileDiff).toContain('+selected change')
    expect(fileDiff).not.toContain('sibling change')
    expect(await gitDiff([src], src)).toBe(directoryDiff)
    await expect(gitDiff([src], src, path.join(repo, 'file.txt'))).rejects.toMatchObject({ status: 403 })
  })

  it('reports a directory outside Git and shows staged changes before the first commit', async () => {
    const repo = await fixture()
    await expect(gitDiff([repo], repo)).rejects.toMatchObject({ code: 'not_git_repository' })
    git(repo, 'init')
    git(repo, 'add', 'file.txt')
    expect(await gitDiff([repo], repo)).toContain('+content')
  })
})

describe('writeFileText', () => {
  /** Platform-specific, so the CRLF cases are asserted as bytes either way. */
  const crlf = (text: string) => text.replace(/\n/g, '\r\n')

  it('restores the line endings a textarea stripped', async () => {
    const root = await fixture()
    const file = path.join(root, 'win.txt')
    await fs.writeFile(file, crlf('one\ntwo\nthree\n'))

    // The wire carries LF — that is all a browser textarea can produce.
    await writeFileText([root], { path: file, text: 'one\ntwo\nTHREE\n' })

    // Asserted on the raw bytes, not on the decoded string: a string compare
    // would pass even if every line ending had been rewritten.
    const raw = await fs.readFile(file)
    expect(raw.includes('\r\n')).toBe(true)
    expect(raw.toString('utf8')).toBe(crlf('one\ntwo\nTHREE\n'))
  })

  it('does not introduce CRLF into an LF file', async () => {
    const root = await fixture()
    const file = path.join(root, 'unix.txt')
    await fs.writeFile(file, 'one\ntwo\n')
    await writeFileText([root], { path: file, text: 'one\nTWO\n' })
    expect(await fs.readFile(file, 'utf8')).toBe('one\nTWO\n')
  })

  it('accepts an empty string, which is how a file is cleared', async () => {
    const root = await fixture()
    const file = path.join(root, 'empty.txt')
    await fs.writeFile(file, 'gone soon')
    const after = await writeFileText([root], { path: file, text: '' })
    expect(after.text).toBe('')
    expect(after.bytes).toBe(0)
  })

  it('returns the file as it is on disk, with a fresh rev', async () => {
    const root = await fixture()
    const file = path.join(root, 'file.txt')
    const before = await readFileText([root], file)
    const after = await writeFileText([root], { path: file, text: 'changed', rev: before.rev })
    expect(after.text).toBe('changed')
    expect(after.rev).toBeDefined()
    expect(after.rev).not.toBe(before.rev)
    // The new rev must be the one a second read produces, or a client that
    // saves twice without re-reading would get a spurious 409.
    expect(after.rev).toBe((await readFileText([root], file)).rev)
  })

  it('refuses a save when the file changed underneath it', async () => {
    const root = await fixture()
    const file = path.join(root, 'file.txt')
    const before = await readFileText([root], file)
    await fs.writeFile(file, 'the agent got there first')

    await expect(writeFileText([root], { path: file, text: 'from the phone', rev: before.rev })).rejects.toMatchObject({
      status: 409,
      code: 'file_changed',
    })
    expect(await fs.readFile(file, 'utf8')).toBe('the agent got there first')
  })

  it('saves without a rev, for a client that has none to offer', async () => {
    const root = await fixture()
    const file = path.join(root, 'file.txt')
    await expect(writeFileText([root], { path: file, text: 'no rev' })).resolves.toMatchObject({
      text: 'no rev',
    })
  })

  it('never creates a file', async () => {
    const root = await fixture()
    const missing = path.join(root, 'nope.txt')
    await expect(writeFileText([root], { path: missing, text: 'x' })).rejects.toMatchObject({ status: 404 })
    await expect(fs.stat(missing)).rejects.toBeTruthy()
  })

  it('refuses a directory', async () => {
    const root = await fixture()
    await expect(writeFileText([root], { path: root, text: 'x' })).rejects.toMatchObject({ status: 404 })
  })

  it('refuses to escape the workspace roots', async () => {
    const root = await fixture()
    const outside = path.join(path.dirname(root), 'outside.txt')
    await fs.writeFile(outside, 'original')
    await expect(writeFileText([root], { path: outside, text: 'replaced' })).rejects.toBeInstanceOf(WorkspaceError)
    expect(await fs.readFile(outside, 'utf8')).toBe('original')
  })

  it('refuses a binary file', async () => {
    const root = await fixture()
    const file = path.join(root, 'bin.dat')
    await fs.writeFile(file, Buffer.from([0x41, 0x00, 0x42]))
    await expect(writeFileText([root], { path: file, text: 'text' })).rejects.toMatchObject({ status: 415 })
  })

  it('refuses a file that is not UTF-8', async () => {
    // GBK-encoded 中文. Decoding it to a string yields replacement characters,
    // so writing the string back would corrupt the file for good — the one
    // silent encoding failure there is.
    const root = await fixture()
    const file = path.join(root, 'gbk.txt')
    await fs.writeFile(file, Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a]))
    await expect(writeFileText([root], { path: file, text: 'text' })).rejects.toMatchObject({ status: 415 })
    expect((await fs.readFile(file)).toString('hex')).toBe('d6d0cec40a')
  })

  it('refuses a file above the read ceiling', async () => {
    const root = await fixture()
    const file = path.join(root, 'big.txt')
    await fs.writeFile(file, 'x'.repeat(512 * 1024 + 1))
    await expect(writeFileText([root], { path: file, text: 'small' })).rejects.toMatchObject({ status: 413 })
  })

  it('leaves no temp file behind, and none on a failure either', async () => {
    const root = await fixture()
    const file = path.join(root, 'file.txt')
    const before = await readFileText([root], file)
    await writeFileText([root], { path: file, text: 'ok' })
    await expect(writeFileText([root], { path: file, text: 'stale', rev: before.rev })).rejects.toMatchObject({
      status: 409,
    })

    // Dotfiles, which is what the browser hides — the point of naming them that
    // way is that a crashed write cannot leave anything the user can see.
    const leftovers = (await fs.readdir(root)).filter((name) => name.includes('vbtmp'))
    expect(leftovers).toEqual([])
  })
})
