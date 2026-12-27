import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AuthSessionInfo, AuthSessionVia } from '@aiveos/protocol'
import type { Config } from '../config.js'

interface StoredAuthSession {
  id: string
  label: string
  via: AuthSessionVia
  ip?: string
  version: number
  createdAt: number
  lastSeenAt: number
  expiresAt: number
}

interface PersistedAuthSessions {
  sessions: StoredAuthSession[]
  /** Revoked session IDs mapped to their expiry timestamp so JWTs cannot be replayed after restart. */
  revoked: Record<string, number>
}

interface SessionStore {
  sessions: Map<string, StoredAuthSession>
  revoked: Map<string, number>
  lastTouchWrite: Map<string, number>
}

const MAX_SESSIONS = 100
const TOUCH_THROTTLE_MS = 60_000

const stores = new WeakMap<Config, SessionStore>()

function storePath(config: Config): string | null {
  return config.stateDir ? path.join(config.stateDir, 'auth-sessions.json') : null
}

function loadStore(config: Config): SessionStore {
  const cached = stores.get(config)
  if (cached) return cached

  const store: SessionStore = {
    sessions: new Map(),
    revoked: new Map(),
    lastTouchWrite: new Map(),
  }

  const file = storePath(config)
  if (file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<PersistedAuthSessions>
      const now = Date.now()
      if (Array.isArray(raw.sessions)) {
        for (const item of raw.sessions) {
          if (
            item &&
            typeof item === 'object' &&
            typeof item.id === 'string' &&
            typeof item.label === 'string' &&
            (item.via === 'pin' || item.via === 'pairing' || item.via === 'qr') &&
            typeof item.version === 'number' &&
            typeof item.createdAt === 'number' &&
            typeof item.lastSeenAt === 'number' &&
            typeof item.expiresAt === 'number' &&
            item.expiresAt > now &&
            item.version === config.sessionVersion
          ) {
            store.sessions.set(item.id, item)
          }
        }
      }
      if (raw.revoked && typeof raw.revoked === 'object') {
        for (const [id, exp] of Object.entries(raw.revoked)) {
          if (typeof exp === 'number' && exp > now) {
            store.revoked.set(id, exp)
          }
        }
      }
    } catch {
      // First run or unreadable file — start clean.
    }
  }

  stores.set(config, store)
  return store
}

function pruneStore(config: Config, store: SessionStore): void {
  const now = Date.now()
  for (const [id, entry] of store.sessions) {
    if (entry.expiresAt <= now || entry.version !== config.sessionVersion) {
      store.sessions.delete(id)
    }
  }
  for (const [id, exp] of store.revoked) {
    if (exp <= now) store.revoked.delete(id)
  }
}

function persistStore(config: Config, store: SessionStore): void {
  const file = storePath(config)
  if (!file) return
  pruneStore(config, store)
  const payload: PersistedAuthSessions = {
    sessions: [...store.sessions.values()],
    revoked: Object.fromEntries(store.revoked.entries()),
  }
  let tmp: string | undefined
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch {
    if (tmp) {
      try {
        fs.rmSync(tmp, { force: true })
      } catch {
        /* ignore */
      }
    }
    // Best-effort persistence; in-memory revocation still applies immediately.
  }
}

export function recordSession(
  config: Config,
  input: {
    id: string
    label: string
    via: AuthSessionVia
    ip?: string
    expiresAt: number
  },
): void {
  const store = loadStore(config)
  pruneStore(config, store)
  const now = Date.now()
  store.revoked.delete(input.id)
  store.sessions.set(input.id, {
    id: input.id,
    label: input.label,
    via: input.via,
    ...(input.ip ? { ip: input.ip } : {}),
    version: config.sessionVersion,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: input.expiresAt,
  })
  while (store.sessions.size > MAX_SESSIONS) {
    const oldest = [...store.sessions.values()].sort((a, b) => a.lastSeenAt - b.lastSeenAt)[0]
    if (!oldest) break
    store.sessions.delete(oldest.id)
  }
  persistStore(config, store)
}

export function touchSession(config: Config, sid: string | undefined, ip?: string): void {
  if (!sid) return
  const store = loadStore(config)
  const entry = store.sessions.get(sid)
  if (!entry) return
  const now = Date.now()
  entry.lastSeenAt = now
  if (ip) entry.ip = ip
  const lastWrite = store.lastTouchWrite.get(sid) ?? 0
  if (now - lastWrite >= TOUCH_THROTTLE_MS) {
    store.lastTouchWrite.set(sid, now)
    persistStore(config, store)
  }
}

export function isSessionRevoked(config: Config, sid: string | undefined): boolean {
  if (!sid) return false
  const store = loadStore(config)
  const exp = store.revoked.get(sid)
  if (exp === undefined) return false
  if (exp <= Date.now()) {
    store.revoked.delete(sid)
    return false
  }
  return true
}

export function revokeSession(config: Config, sid: string): boolean {
  const store = loadStore(config)
  pruneStore(config, store)
  const existing = store.sessions.get(sid)
  const alreadyRevoked = store.revoked.has(sid)
  store.sessions.delete(sid)
  store.lastTouchWrite.delete(sid)
  const until = existing ? existing.expiresAt : Date.now() + config.sessionTtlMs
  store.revoked.set(sid, until)
  persistStore(config, store)
  return Boolean(existing) || !alreadyRevoked
}

export function hasSession(config: Config, sid: string): boolean {
  const store = loadStore(config)
  pruneStore(config, store)
  return store.sessions.has(sid)
}

export function clearAllSessions(config: Config): void {
  const store = loadStore(config)
  store.sessions.clear()
  store.revoked.clear()
  store.lastTouchWrite.clear()
  persistStore(config, store)
}

export function listSessions(config: Config, currentSid?: string): AuthSessionInfo[] {
  const store = loadStore(config)
  pruneStore(config, store)
  return [...store.sessions.values()]
    .map(
      (entry): AuthSessionInfo => ({
        id: entry.id,
        label: entry.label,
        via: entry.via,
        ...(entry.ip ? { ip: entry.ip } : {}),
        createdAt: entry.createdAt,
        lastSeenAt: entry.lastSeenAt,
        expiresAt: entry.expiresAt,
        current: Boolean(currentSid && entry.id === currentSid),
      }),
    )
    .sort((a, b) => {
      if (a.current !== b.current) return a.current ? -1 : 1
      return b.lastSeenAt - a.lastSeenAt
    })
}

export function describeClientDevice(headers: Record<string, string | string[] | undefined>): string {
  const rawClient = headers['x-aiveos-client']
  const clientHint = (Array.isArray(rawClient) ? rawClient[0] : rawClient)?.trim()
  if (clientHint) {
    if (/^aiveos mobile \(android\)$/i.test(clientHint)) return 'AiveOS 灵舵 · Android'
    if (/^aiveos mobile \(ios\)$/i.test(clientHint)) return 'AiveOS 灵舵 · iOS'
    if (/^aiveos mobile/i.test(clientHint)) return 'AiveOS 灵舵'
    return clientHint.replace(/[\r\n\t]+/g, ' ').slice(0, 64)
  }

  const rawUa = headers['user-agent']
  const ua = (Array.isArray(rawUa) ? rawUa[0] : rawUa) ?? ''
  const rawOrigin = headers.origin
  const origin = (Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin)?.toLowerCase() ?? ''

  if (
    origin === 'capacitor://localhost' ||
    origin === 'app://aiveos' ||
    (origin === 'https://localhost' && /android|iphone|ipad/i.test(ua))
  ) {
    if (/android/i.test(ua)) return 'AiveOS 灵舵 · Android'
    if (/iphone|ipad|ios/i.test(ua)) return 'AiveOS 灵舵 · iOS'
    return 'AiveOS 客户端'
  }

  if (!ua) return '未知设备'

  let os = ''
  if (/tesla/i.test(ua)) os = 'Tesla 车机'
  else if (/carplay|automotive|android auto/i.test(ua)) os = '车机浏览器'
  else if (/android tv|googletv|smart-?tv|web0s|webos|tizen|bravia|aft[a-z0-9]/i.test(ua)) os = '智能电视'
  else if (/harmonyos|openharmony/i.test(ua)) os = 'HarmonyOS'
  else if (/iphone/i.test(ua)) os = 'iPhone'
  else if (/ipad/i.test(ua)) os = 'iPad'
  else if (/android/i.test(ua)) os = 'Android'
  else if (/windows/i.test(ua)) os = 'Windows'
  else if (/mac os x|macintosh/i.test(ua)) os = 'macOS'
  else if (/linux/i.test(ua)) os = 'Linux'

  let browser = ''
  if (/edg\//i.test(ua)) browser = 'Edge'
  else if (/firefox\//i.test(ua)) browser = 'Firefox'
  else if (/chrome\//i.test(ua) && !/opr\//i.test(ua)) browser = 'Chrome'
  else if (/safari\//i.test(ua) && !/chrome\//i.test(ua)) browser = 'Safari'

  if (os && browser) return `${os} · ${browser}`
  if (os) return os
  if (browser) return browser
  return '网页浏览器'
}
