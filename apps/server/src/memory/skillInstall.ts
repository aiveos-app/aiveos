import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Config } from '../config.js'
import { resolveInside, workspaceAccessRoots } from '../files/workspace.js'
import { memoryObjectId, memoryProvider, workspacePath } from './scope.js'

export type SkillPackage = {
  id: string
  name: string
  version: number
  digest: string
  files: Record<string, string>
}

export type SkillInstallAction = {
  action: 'install' | 'remove' | 'status'
  provider: string
  cwd: string
  skill: SkillPackage
}

type Envelope = { action: SkillInstallAction; expires: number; signature: string }
type Marker = { id: string; version: number; digest: string; files: Record<string, string> }
const markerFile = '.aiveos-memory.json'
const digestPattern = /^[a-f0-9]{64}$/
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const device = /^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/i
const document =
  /^(?:SKILL\.md|LICENSE(?:\.[a-zA-Z0-9]+)?|(?:references|tests|assets)\/(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/){0,6}[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.(?:md|txt|json|ya?ml|toml|csv))$/i
const sum = (value: string | Buffer) => crypto.createHash('sha256').update(value).digest('hex')
const signatureFor = (action: SkillInstallAction, expires: number, secret: string) =>
  crypto
    .createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(JSON.stringify([action, expires]))
    .digest('hex')

export function signSkillAction(action: SkillInstallAction, secret: string): Envelope {
  const expires = Date.now() + 30_000
  return { action, expires, signature: signatureFor(action, expires, secret) }
}

export function openSkillAction(input: unknown, secret: string) {
  const value = input as Partial<Envelope> | undefined
  if (
    !value?.action ||
    typeof value.expires !== 'number' ||
    !Number.isSafeInteger(value.expires) ||
    value.expires < Date.now() ||
    value.expires > Date.now() + 60_000 ||
    typeof value.signature !== 'string' ||
    !digestPattern.test(value.signature)
  )
    return
  const expected = signatureFor(value.action, value.expires, secret)
  if (crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(value.signature, 'hex'))) return value.action
}

function validate(action: SkillInstallAction) {
  const { skill, provider, cwd } = action
  if (
    !skill ||
    !memoryProvider.test(provider) ||
    workspacePath(cwd) !== cwd ||
    !memoryObjectId.test(skill.id) ||
    typeof skill.name !== 'string' ||
    skill.name.length > 64 ||
    !skillName.test(skill.name) ||
    device.test(skill.name) ||
    !Number.isSafeInteger(skill.version) ||
    skill.version < 1 ||
    !digestPattern.test(skill.digest) ||
    !skill.files ||
    typeof skill.files !== 'object' ||
    !['status', 'install', 'remove'].includes(action.action)
  )
    throw new Error('memory_skill_install_invalid')
  const files = Object.entries(skill.files)
  if (action.action !== 'install') return
  if (
    !files.length ||
    files.length > 40 ||
    !skill.files['SKILL.md'] ||
    new Set(files.map(([file]) => file.toLowerCase())).size !== files.length
  )
    throw new Error('memory_skill_install_invalid')
  let bytes = 0
  for (const [file, text] of files) {
    if (
      file.length > 200 ||
      !document.test(file) ||
      file.split('/').some((part) => part.endsWith('.') || device.test(part)) ||
      typeof text !== 'string' ||
      text.includes('\0') ||
      Buffer.byteLength(text) > 64 * 1024
    )
      throw new Error('memory_skill_document_required')
    bytes += Buffer.byteLength(text)
  }
  if (bytes > 256 * 1024) throw new Error('memory_skill_install_invalid')
}

function managed(directory: string, id: string) {
  const entries: string[] = []
  function visit(base: string, prefix = '') {
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      const relative = prefix + entry.name
      if (entries.length > 40 || relative.length > 200 || entry.isSymbolicLink())
        throw new Error('memory_skill_local_changes')
      if (entry.isDirectory()) visit(path.join(base, entry.name), `${relative}/`)
      else if (entry.isFile()) entries.push(relative)
      else throw new Error('memory_skill_local_changes')
    }
  }
  if (!fs.lstatSync(directory).isDirectory()) throw new Error('memory_skill_local_changes')
  const markerPath = path.join(directory, markerFile)
  if (!fs.existsSync(markerPath)) throw new Error('memory_skill_unmanaged')
  if (!fs.lstatSync(markerPath).isFile() || fs.statSync(markerPath).size > 16_384)
    throw new Error('memory_skill_local_changes')
  const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as Marker
  if (marker.id !== id || !marker.files || !digestPattern.test(marker.digest) || !Number.isSafeInteger(marker.version))
    throw new Error('memory_skill_unmanaged')
  visit(directory)
  const contentFiles = entries.filter((file) => file !== markerFile)
  if (contentFiles.length !== Object.keys(marker.files).length) throw new Error('memory_skill_local_changes')
  for (const file of contentFiles) {
    const target = path.join(directory, file)
    if (
      !Object.hasOwn(marker.files, file) ||
      fs.statSync(target).size > 64 * 1024 ||
      sum(fs.readFileSync(target)) !== marker.files[file]
    )
      throw new Error('memory_skill_local_changes')
  }
  return marker
}

export function runSkillAction(config: Config, action: SkillInstallAction) {
  validate(action)
  const { skill, provider } = action
  const workspace = resolveInside(
    workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess),
    action.cwd,
  )
  if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory())
    throw new Error('memory_skill_workspace_missing')
  const convention = provider === 'claude' ? '.claude' : provider === 'opencode' ? '.opencode' : '.agents'
  const root = path.join(workspace, convention, 'skills')
  for (const candidate of [path.join(workspace, convention), root])
    if (
      fs.existsSync(candidate) &&
      (fs.lstatSync(candidate).isSymbolicLink() || !fs.lstatSync(candidate).isDirectory())
    )
      throw new Error('memory_skill_local_changes')
  const target = resolveInside([workspace], path.join(root, skill.name))
  const previous = fs.existsSync(target) ? managed(target, skill.id) : undefined
  const status = (marker: Marker | undefined) => ({
    installed: Boolean(marker),
    ...(marker ? { version: marker.version, digest: marker.digest } : {}),
  })
  if (action.action === 'status') return status(previous)
  if (action.action === 'remove') {
    if (previous) {
      const disabled = path.join(root, `.aivemem-removed-${crypto.randomUUID()}`)
      fs.renameSync(target, disabled)
      fs.rmSync(disabled, { recursive: true, force: true })
    }
    return status(undefined)
  }
  if (previous?.digest === skill.digest && previous.version === skill.version) return status(previous)

  fs.mkdirSync(root, { recursive: true })
  const staging = fs.mkdtempSync(path.join(root, '.aivemem-stage-'))
  const displaced = path.join(root, `.aivemem-previous-${crypto.randomUUID()}`)
  try {
    const hashes: Record<string, string> = {}
    for (const [file, body] of Object.entries(skill.files)) {
      const output = path.join(staging, file)
      fs.mkdirSync(path.dirname(output), { recursive: true })
      fs.writeFileSync(output, body, { flag: 'wx', mode: 0o600 })
      hashes[file] = sum(body)
    }
    const marker = { id: skill.id, version: skill.version, digest: skill.digest, files: hashes }
    fs.writeFileSync(path.join(staging, markerFile), JSON.stringify(marker), { flag: 'wx', mode: 0o600 })
    if (previous) fs.renameSync(target, displaced)
    try {
      fs.renameSync(staging, target)
    } catch (error) {
      if (previous) fs.renameSync(displaced, target)
      throw error
    }
    if (previous) fs.rmSync(displaced, { recursive: true, force: true })
    return status(marker)
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}
