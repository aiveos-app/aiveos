import { open, stat } from 'node:fs/promises'
import path from 'node:path'
import type { MemoryEnvironment } from '@aiveos/protocol'

const packageManagers = ['npm', 'pnpm', 'yarn', 'bun']
const platforms = [
  'win32',
  'linux',
  'darwin',
  'aix',
  'android',
  'freebsd',
  'openbsd',
  'sunos',
  'haiku',
  'netbsd',
  'cygwin',
]
const languages = ['node', 'go', 'rust', 'python', 'dotnet', 'java']

export function memoryEnvironment(value: unknown): MemoryEnvironment | undefined {
  if (!value || typeof value !== 'object') return
  const { os, language, package_manager } = value as Partial<MemoryEnvironment>
  return {
    ...(os && platforms.includes(os) ? { os } : {}),
    ...(language && languages.includes(language) ? { language } : {}),
    ...(package_manager && packageManagers.includes(package_manager) ? { package_manager } : {}),
  }
}

const ENV_CACHE_TTL_MS = 5 * 60_000
const ENV_CACHE_MAX = 128
const envCache = new Map<string, { value: MemoryEnvironment; expiresAt: number }>()
const envInFlight = new Map<string, Promise<MemoryEnvironment>>()

async function detectWorkspaceMemoryEnvironment(cwd: string): Promise<MemoryEnvironment> {
  const exists = (file: string) =>
    stat(path.join(cwd, file)).then(
      (entry) => entry.isFile(),
      () => false,
    )
  const [node, go, rust, python, dotnet, maven, gradle] = await Promise.all(
    ['package.json', 'go.mod', 'Cargo.toml', 'pyproject.toml', 'global.json', 'pom.xml', 'build.gradle'].map(exists),
  )
  const environment: MemoryEnvironment = { os: process.platform }
  const knownLanguages = [node, go, rust, python, dotnet, maven || gradle]
  if (knownLanguages.filter(Boolean).length === 1) environment.language = languages[knownLanguages.indexOf(true)]
  if (!node) return environment
  const manifest = await open(path.join(cwd, 'package.json'), 'r').catch(() => undefined)
  if (manifest) {
    try {
      const buffer = Buffer.alloc(32 * 1024)
      const { bytesRead } = await manifest.read(buffer)
      const { packageManager } = JSON.parse(buffer.toString('utf8', 0, bytesRead)) as { packageManager?: unknown }
      const name = typeof packageManager === 'string' ? packageManager.split('@')[0] : undefined
      if (name && packageManagers.includes(name)) environment.package_manager = name
    } catch {
      // The lockfile still identifies a package manager if the manifest is being edited.
    } finally {
      await manifest.close()
    }
  }
  if (environment.package_manager) return environment
  const locks = await Promise.all(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'].map(exists))
  if (locks.filter(Boolean).length === 1) environment.package_manager = packageManagers[locks.indexOf(true)]
  return environment
}

export async function workspaceMemoryEnvironment(cwd: string): Promise<MemoryEnvironment> {
  const now = Date.now()
  const cached = envCache.get(cwd)
  if (cached && cached.expiresAt > now) return { ...cached.value }
  const inFlight = envInFlight.get(cwd)
  if (inFlight) return { ...(await inFlight) }
  const probe = detectWorkspaceMemoryEnvironment(cwd)
    .then((environment) => {
      envCache.delete(cwd)
      if (envCache.size >= ENV_CACHE_MAX) {
        const oldest = envCache.keys().next().value
        if (oldest !== undefined) envCache.delete(oldest)
      }
      envCache.set(cwd, { value: environment, expiresAt: Date.now() + ENV_CACHE_TTL_MS })
      return environment
    })
    .finally(() => {
      envInFlight.delete(cwd)
    })
  envInFlight.set(cwd, probe)
  return { ...(await probe) }
}
