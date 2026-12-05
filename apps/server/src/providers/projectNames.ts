import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ProjectName } from '@aiveos/protocol'

function validPath(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\0') && path.isAbsolute(value)
}

export function projectNameKey(value: string): string {
  const normalized = path.resolve(value)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.trim().length <= 100 &&
    ![...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
}

export class ProjectNameStore {
  private readonly file: string

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'project-names.json')
  }

  list(): ProjectName[] {
    let data: unknown
    try {
      data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    if (!Array.isArray(data) || !data.every((item) => item && validPath(item.path) && validName(item.name))) {
      throw new Error('Invalid project names file')
    }
    return data
  }

  rename(cwd: unknown, name: unknown): ProjectName | undefined {
    if (!validPath(cwd) || !validName(name)) return undefined
    const renamed = { path: path.resolve(cwd), name: name.trim() }
    const key = projectNameKey(renamed.path)
    const names = this.list().filter((item) => projectNameKey(item.path) !== key)
    names.push(renamed)
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const temporary = `${this.file}.${randomUUID()}.tmp`
    try {
      fs.writeFileSync(temporary, JSON.stringify(names, null, 2), { mode: 0o600, flag: 'wx' })
      fs.renameSync(temporary, this.file)
    } finally {
      fs.rmSync(temporary, { force: true })
    }
    return renamed
  }
}
