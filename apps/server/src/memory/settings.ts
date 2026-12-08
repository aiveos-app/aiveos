import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { MemoryClient } from './client.js'
import { memoryRunnerId } from './scope.js'

type Connection = { url: string; token: string }
type SavedSettings = { connection?: Connection; preferences?: Record<string, boolean>; enabled?: boolean }

export class MemorySettingsError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message)
  }
}

export class MemorySettings {
  readonly #file: string
  #active?: MemoryClient
  #connection?: Connection
  #preferences = new Map<string, boolean>()
  #operations?: AbortController
  #readable = true
  #connecting = false

  constructor(
    stateDir: string,
    startupClient?: MemoryClient,
    private readonly webSetup = true,
  ) {
    this.#file = path.join(stateDir, 'memory', 'settings.json')
    this.#active = startupClient
    try {
      const saved = JSON.parse(readFileSync(this.#file, 'utf8')) as SavedSettings
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('invalid settings')
      if (saved.connection !== undefined) {
        const { connection, client } = connectInput(saved.connection)
        this.#connection = connection
        if (this.webSetup) this.#active ??= client
      }
      if (saved.preferences !== undefined) {
        if (!saved.preferences || typeof saved.preferences !== 'object' || Array.isArray(saved.preferences))
          throw new Error('invalid preferences')
        const entries = Object.entries(saved.preferences)
        if (entries.some(([runner, enabled]) => !memoryRunnerId.test(runner) || typeof enabled !== 'boolean'))
          throw new Error('invalid preference value')
        this.#preferences = new Map(entries)
      }
      if (saved.enabled !== undefined && typeof saved.enabled !== 'boolean') throw new Error('invalid memory setting')
      if (saved.enabled) this.#operations = new AbortController()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      this.#readable = false
      this.#active = startupClient
    }
  }

  client = () => this.#active
  operationSignal = () => (this.#readable ? this.#operations?.signal : undefined)
  enabled = () => Boolean(this.operationSignal())

  setEnabled(enabled: boolean) {
    if (!this.#readable) throw new MemorySettingsError('memory_settings_unavailable', 503)
    if (this.enabled() === enabled) return
    this.#save(this.#preferences, this.#connection, enabled)
    if (enabled) this.#operations = new AbortController()
    else {
      const operations = this.#operations
      this.#operations = undefined
      operations?.abort()
    }
  }

  preference = (runner: string): boolean | undefined => {
    // An unavailable settings file may contain an explicit pause.
    return this.#readable ? this.#preferences.get(runner) : false
  }

  get canConnect() {
    return this.webSetup && this.#readable && this.#active === undefined
  }

  setPreference(runner: string, enabled: boolean) {
    if (!this.#readable) throw new MemorySettingsError('memory_settings_unavailable', 503)
    if (this.#preferences.get(runner) === enabled) return
    const preferences = new Map(this.#preferences).set(runner, enabled)
    this.#save(preferences, this.#connection)
    this.#preferences = preferences
  }

  async connect(input: unknown) {
    if (!this.canConnect || this.#connecting) throw new MemorySettingsError('memory_connection_already_configured', 409)
    const { connection, client } = connectInput(input)
    this.#connecting = true
    try {
      const signal = AbortSignal.timeout(4_000)
      const profile = await client.call<{ admin?: boolean }>('GET', '/v1/profile', undefined, undefined, signal)
      if (profile.status === 401 || profile.status === 403 || (profile.status === 200 && profile.body?.admin !== true))
        throw new MemorySettingsError('memory_admin_credential_required', 403)
      if (profile.status !== 200) throw new MemorySettingsError('memory_runtime_unavailable', 503)
      const status = await client.call<{ status?: string; database?: string }>(
        'GET',
        '/v1/status',
        undefined,
        undefined,
        signal,
      )
      if (status.status !== 200 || status.body?.status !== 'ready' || status.body?.database !== 'ok')
        throw new MemorySettingsError('memory_runtime_unavailable', 503)
      this.#save(this.#preferences, connection)
      this.#connection = connection
      this.#active = client
    } finally {
      this.#connecting = false
    }
  }

  #save(preferences: Map<string, boolean>, connection: Connection | undefined, enabled = this.enabled()) {
    const temporary = `${this.#file}.${randomUUID()}.tmp`
    try {
      mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 })
      writeFileSync(temporary, JSON.stringify({ connection, preferences: Object.fromEntries(preferences), enabled }), {
        flag: 'wx',
        flush: true,
        mode: 0o600,
      })
      renameSync(temporary, this.#file)
    } catch {
      throw new MemorySettingsError('memory_settings_unwritable', 503)
    } finally {
      try {
        rmSync(temporary, { force: true })
      } catch {
        // Preserve the write error.
      }
    }
  }
}

function connectInput(input: unknown) {
  const { url, token } = (input ?? {}) as Partial<Connection>
  if (
    typeof url !== 'string' ||
    url.length > 1_024 ||
    typeof token !== 'string' ||
    token.length < 32 ||
    token.length > 512 ||
    /\s/.test(token)
  )
    throw new MemorySettingsError('memory_configuration_invalid', 400)
  try {
    const connection = { url: url.trim(), token }
    return { connection, client: new MemoryClient(connection.url, connection.token) }
  } catch {
    throw new MemorySettingsError('memory_configuration_invalid', 400)
  }
}
