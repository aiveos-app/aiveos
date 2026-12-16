import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { EnvHttpProxyAgent, fetch } from 'undici'
import type { AccountQuota } from '@aiveos/protocol'

type Data = Omit<AccountQuota, 'updatedAt' | 'stale'>
const percent = (n: number) => Math.min(100, Math.max(0, Math.round(n)))
const timestamp = (s: unknown) => (typeof s === 'string' ? Date.parse(s) || undefined : undefined)

// One cache per provider instance. Never reuse old data across connection changes.
export class QuotaCache {
  private current?: { key: string; value: AccountQuota | null; until: number; pending?: Promise<AccountQuota | null> }
  async read(identity: unknown, refresh: boolean, load: () => Promise<Data | null>) {
    const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
    if (this.current?.key !== key) this.current = { key, value: null, until: 0 }
    const entry = this.current
    if (entry.pending) return entry.pending
    if (!refresh && entry.until > Date.now()) return entry.value
    entry.pending = Promise.resolve()
      .then(load)
      .then((data) => {
        const updatedAt = Date.now()
        entry.value = data ? { ...data, updatedAt } : null
        entry.until = Math.min(
          updatedAt + (data ? 15 * 60_000 : 60_000),
          ...(data?.windows ?? []).map((w) => (w.resetsAt && w.resetsAt > updatedAt ? w.resetsAt : Infinity)),
        )
      })
      .catch(() => {
        if (entry.value) entry.value = { ...entry.value, stale: true }
        entry.until = Date.now() + 60000
      })
      .then(() => (this.current === entry ? entry.value : null))
      .finally(() => {
        entry.pending = undefined
      })
    return entry.pending
  }

  gateway(base: string, key: string, env: NodeJS.ProcessEnv, refresh: boolean, headers?: Headers, profile?: string) {
    const url = new URL(base)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
    const auth = headers ?? new Headers()
    if (key) auth.set('authorization', 'Bearer ' + key)
    if (!auth.has('authorization') && !auth.has('x-api-key')) return null
    url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1/usage'
    const requestHeaders: Record<string, string> = {}
    auth.forEach((value, name) => {
      requestHeaders[name] = value
    })
    const fallback = env.all_proxy || env.ALL_PROXY
    const options = {
      httpProxy: env.http_proxy || env.HTTP_PROXY || fallback,
      httpsProxy: env.https_proxy || env.HTTPS_PROXY || fallback,
      noProxy: env.no_proxy ?? env.NO_PROXY,
    }
    return this.read([profile, url.href, requestHeaders, options], refresh, async () => {
      const dispatcher = new EnvHttpProxyAgent(options)
      try {
        const response = await fetch(url, {
          headers: requestHeaders,
          dispatcher,
          redirect: 'error',
          signal: AbortSignal.timeout(12000),
        })
        if (!response.ok) throw new Error('quota unavailable')
        return gatewayQuota(await response.json(), profile || url.host)
      } finally {
        await dispatcher.destroy()
      }
    })
  }
}

export function gatewayQuota(payload: unknown, source: string): Data | null {
  const data = payload as {
    subscription?: Record<string, unknown>
    isValid?: boolean
    remaining?: number
    unit?: string
  }
  if (!data || data.isValid === false) return null
  const sub = data.subscription ?? {}
  const windows: Data['windows'] = []
  const details: string[] = []
  for (const [period, label] of [
    ['daily', '今日'],
    ['weekly', '本周'],
    ['monthly', '本月'],
  ]) {
    const used = sub[period + '_usage_usd'],
      limit = sub[period + '_limit_usd']
    if (typeof used !== 'number' || !Number.isFinite(used)) continue
    if (typeof limit === 'number' && limit > 0) {
      windows.push({
        label,
        remaining: percent(100 * (1 - used / limit)),
        detail: `已用 $${used.toFixed(2)} / $${limit.toFixed(2)}`,
      })
    } else details.push(`${label}已用 $${used.toFixed(2)}`)
  }
  if (!windows.length && data.unit === 'USD' && typeof data.remaining === 'number' && data.remaining > 0)
    details.push('可用余额 $' + data.remaining.toFixed(2))
  const expiresAt = timestamp(sub.expires_at)
  return windows.length || details.length ? { source, windows, details, expiresAt } : null
}

export function agyQuota(payload: unknown): Data | null {
  type Bucket = { window: string; remaining_fraction: number; reset_time?: string }
  type Group = { name: string; description?: string; buckets?: Bucket[] }
  const groups = (payload as { command?: { data?: { groups?: Group[] } } })?.command?.data?.groups
  if (!Array.isArray(groups)) return null
  const windows: Data['windows'] = []
  for (const group of groups) {
    const models = group.description
      ?.split(':')
      .slice(1)
      .join(':')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    for (const b of group.buckets ?? []) {
      if (!Number.isFinite(b.remaining_fraction)) continue
      windows.push({
        group: group.name,
        models,
        label: b.window === 'weekly' ? '每周' : b.window === '5h' ? '5 小时' : b.window,
        remaining: percent(b.remaining_fraction * 100),
        resetsAt: timestamp(b.reset_time),
      })
    }
  }
  return windows.length ? { source: 'AGY CLI', windows } : null
}

export async function readAgyQuota(bin: string, proxy?: NodeJS.ProcessEnv) {
  const { stdout } = await promisify(execFile)(bin, ['usage', '--json'], {
    env: { ...process.env, ...proxy },
    windowsHide: true,
    timeout: 35000,
  })
  return agyQuota(JSON.parse(stdout))
}

export function claudeQuota(
  limits?: {
    five_hour?: { utilization: number | null; resets_at: string | null } | null
    seven_day?: { utilization: number | null; resets_at: string | null } | null
  } | null,
): Data | null {
  const windows: Data['windows'] = []
  for (const [minutes, w] of [
    [300, limits?.five_hour],
    [10080, limits?.seven_day],
  ] as const) {
    if (w && typeof w.utilization === 'number' && Number.isFinite(w.utilization))
      windows.push({ minutes, remaining: percent(100 - w.utilization), resetsAt: timestamp(w.resets_at) })
  }
  return windows.length ? { source: 'Claude Code', windows } : null
}
