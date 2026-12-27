import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { MemorySignal } from '@aiveos/protocol'
import { signalKey, validateSignal } from './signal.js'

type Result = 'accepted' | 'unbound' | 'rejected' | 'retry'
type Entry = { signal: MemorySignal; createdAt: number }
type Retry = { attempts: number; at: number }
const emptyCounters = { capacity: 0, expired: 0, unbound: 0, rejected: 0, corrupt: 0 }
type Statistics = {
  droppedByReason: typeof emptyCounters
  damagedFiles: number
  lastCapturedAt?: number
  lastDeliveredAt?: number
  lastRecallAt?: number
}
const capacity = 512
const maxBytes = 2 * 1024 * 1024
const retention = 7 * 24 * 60 * 60 * 1000
const drainBatchSize = 16

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export class MemoryOutbox {
  private entries = new Map<string, Entry>()
  private retries = new Map<string, Retry>()
  private statistics: Statistics = { droppedByReason: { ...emptyCounters }, damagedFiles: 0 }
  private serial: Promise<void> = Promise.resolve()
  private timer?: NodeJS.Timeout
  private scheduledAt?: number
  private delivery?: Promise<void>
  private stopped = false
  private loaded = false
  private failed = false
  private statisticsWriteFailed = false

  constructor(
    private file: string,
    private deliver: (signal: MemorySignal) => Promise<Result>,
    private report: (code: string) => void,
    private enabled: () => boolean = () => true,
  ) {
    this.schedule(0)
  }

  status() {
    const droppedByReason = { ...this.statistics.droppedByReason }
    return {
      queued: this.entries.size,
      capacity,
      dropped: Object.values(droppedByReason).reduce((total, count) => total + count, 0),
      unavailable: this.failed,
      ...this.statistics,
      droppedByReason,
      oldestQueuedAt: this.entries.values().next().value?.createdAt,
      retrying: this.retries.size,
    }
  }

  async enqueue(signals: MemorySignal[]): Promise<number> {
    return this.update(async () => {
      if (this.stopped || !this.enabled()) return 0
      await this.load()
      if (this.stopped || !this.enabled()) return 0
      const next = new Map(this.entries)
      const statistics = this.copyStatistics()
      const now = Date.now()
      this.expire(next, statistics, now)
      let bytes = 2
      for (const entry of next.values()) bytes += this.entryBytes(entry)
      let changed = next.size !== this.entries.size
      let added = 0
      for (const raw of signals) {
        const signal = validateSignal(raw)
        if (!signal) {
          statistics.droppedByReason.rejected++
          changed = true
          continue
        }
        const id = signalKey(signal)
        if (next.has(id)) continue
        const entry = { signal, createdAt: now }
        const size = this.entryBytes(entry)
        if (next.size >= capacity || bytes + size > maxBytes) {
          statistics.droppedByReason.capacity++
          changed = true
          continue
        }
        next.set(id, entry)
        bytes += size
        added++
      }
      if (added) statistics.lastCapturedAt = now
      if (added || changed) await this.save(next, statistics)
      this.schedule(0)
      return added
    })
  }

  async close() {
    this.stopped = true
    clearTimeout(this.timer)
    await this.delivery
    await this.serial
  }

  private entryBytes(entry: Entry) {
    return Buffer.byteLength(JSON.stringify(entry)) + 1
  }

  private copyStatistics(): Statistics {
    return { ...this.statistics, droppedByReason: { ...this.statistics.droppedByReason } }
  }

  private async load() {
    if (this.loaded) return
    try {
      const statistics = await this.loadStatistics()
      let contents: string | undefined
      try {
        if ((await stat(this.file)).size <= maxBytes) contents = await readFile(this.file, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        this.statistics = statistics
        this.loaded = true
        this.failed = false
        return
      }
      let saved: unknown
      try {
        saved = contents && JSON.parse(contents)
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
      if (!Array.isArray(saved)) {
        // Keep at most one unreadable snapshot so a damaged file cannot block capture.
        await rename(this.file, `${this.file}.unreadable`)
        statistics.damagedFiles++
        this.report('memory_outbox_unreadable')
        await this.save(this.entries, statistics)
        this.loaded = true
        return
      }
      const entries = new Map<string, Entry>()
      for (const entry of saved) {
        const signal = validateSignal(entry?.signal)
        if (!signal || !nonnegativeInteger(entry?.createdAt)) {
          statistics.droppedByReason.corrupt++
          continue
        }
        if (entries.size >= capacity) {
          statistics.droppedByReason.capacity++
          continue
        }
        entries.set(signalKey(signal), { signal, createdAt: entry.createdAt })
      }
      this.expire(entries, statistics, Date.now())
      await this.save(entries, statistics)
      this.loaded = true
    } catch (error) {
      if (!this.failed) this.report('memory_outbox_unreadable')
      this.failed = true
      throw error
    }
  }

  private async loadStatistics(): Promise<Statistics> {
    const statistics: Statistics = { droppedByReason: { ...emptyCounters }, damagedFiles: 0 }
    const file = `${this.file}.health`
    try {
      if ((await stat(file)).size > 1024) throw new Error('queue health too large')
      const saved = JSON.parse(await readFile(file, 'utf8')) as Partial<Statistics> | null
      if (!saved) return statistics
      for (const reason of Object.keys(emptyCounters) as (keyof typeof emptyCounters)[]) {
        const count = saved.droppedByReason?.[reason]
        if (nonnegativeInteger(count)) statistics.droppedByReason[reason] = count
      }
      if (nonnegativeInteger(saved.damagedFiles)) statistics.damagedFiles = saved.damagedFiles
      if (nonnegativeInteger(saved.lastCapturedAt)) statistics.lastCapturedAt = saved.lastCapturedAt
      if (nonnegativeInteger(saved.lastDeliveredAt)) statistics.lastDeliveredAt = saved.lastDeliveredAt
      if (nonnegativeInteger(saved.lastRecallAt)) statistics.lastRecallAt = saved.lastRecallAt
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.report('memory_outbox_health_unreadable')
    }
    return statistics
  }

  private async save(entries: Map<string, Entry>, statistics: Statistics) {
    const contents = JSON.stringify([...entries.values()])
    try {
      if (Buffer.byteLength(contents) > maxBytes) throw new Error('queue too large')
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 })
      await this.writeAtomic(this.file, contents)
    } catch {
      if (!this.failed) this.report('memory_outbox_write_failed')
      this.failed = true
      throw new Error('memory_outbox_write_failed')
    }
    this.entries = entries
    this.statistics = statistics
    this.failed = false
    for (const key of this.retries.keys()) {
      if (!entries.has(key)) this.retries.delete(key)
    }
    // Older Runner builds can resume the original array after a rollback.
    try {
      await this.writeAtomic(`${this.file}.health`, JSON.stringify(statistics))
      this.statisticsWriteFailed = false
    } catch {
      if (!this.statisticsWriteFailed) this.report('memory_outbox_health_write_failed')
      this.statisticsWriteFailed = true
    }
  }

  private async writeAtomic(file: string, contents: string) {
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, contents, { flag: 'wx', mode: 0o600, flush: true })
      await rename(temp, file)
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
  }

  private expire(entries: Map<string, Entry>, statistics: Statistics, now: number) {
    for (const [key, entry] of entries) {
      if (now - entry.createdAt < retention) continue
      entries.delete(key)
      statistics.droppedByReason.expired++
    }
  }

  private update<T>(run: () => Promise<T>) {
    const operation = this.serial.then(run)
    this.serial = operation.then(
      () => undefined,
      () => undefined,
    )
    return operation
  }

  private schedule(delay: number) {
    const at = Date.now() + delay
    if (this.stopped || this.delivery || (this.scheduledAt !== undefined && this.scheduledAt <= at)) return
    clearTimeout(this.timer)
    this.scheduledAt = at
    this.timer = setTimeout(() => {
      this.scheduledAt = undefined
      this.delivery = this.drain()
        .then((nextDelay) => {
          this.delivery = undefined
          if (nextDelay !== undefined) this.schedule(nextDelay)
        })
        .catch(() => {
          this.delivery = undefined
          this.schedule(1_000)
        })
    }, delay).unref()
  }

  private nextEntry(now: number, settledKeys?: Set<string>) {
    const turns = new Set<string>()
    let earliest: number | undefined
    for (const [key, entry] of this.entries) {
      if (settledKeys?.has(key)) continue
      const { provider, session, turn } = entry.signal
      const turnKey = JSON.stringify([provider, session, turn])
      // The completion event must follow the evidence from its own turn.
      if (turns.has(turnKey)) continue
      turns.add(turnKey)
      const retryAt = this.retries.get(key)?.at ?? 0
      if (retryAt <= now) return { key, entry }
      earliest = Math.min(earliest ?? retryAt, retryAt)
    }
    return { earliest }
  }

  private async drain(): Promise<number | undefined> {
    const initial = await this.update(async () => {
      await this.load()
      const now = Date.now()
      const entries = new Map(this.entries)
      const statistics = this.copyStatistics()
      this.expire(entries, statistics, now)
      if (entries.size !== this.entries.size) await this.save(entries, statistics)
      if (this.stopped || !this.entries.size) return
      if (!this.enabled()) return { earliest: now + 1_000 }
      return this.nextEntry(now)
    })
    if (!initial || this.stopped) return
    if (!initial.entry) {
      return initial.earliest === undefined ? undefined : Math.max(25, initial.earliest - Date.now())
    }
    if (!this.enabled()) return 1_000

    const settled: { key: string; entry: Entry; result: Exclude<Result, 'retry'>; at: number }[] = []
    const settledKeys = new Set<string>()
    let current: { key?: string; entry?: Entry; earliest?: number } = initial

    for (let delivered = 0; delivered < drainBatchSize; delivered++) {
      if (delivered > 0) {
        if (this.stopped || !this.enabled()) break
        current = this.nextEntry(Date.now(), settledKeys)
      }
      if (!current.entry || !current.key) break
      const { key, entry } = current
      const result = await this.deliver(entry.signal).catch(() => 'retry' as const)
      if (result === 'retry') {
        const attempts = Math.min(7, (this.retries.get(key)?.attempts ?? 0) + 1)
        if (this.entries.has(key)) {
          this.retries.set(key, { attempts, at: Date.now() + Math.min(60_000, 500 * 2 ** attempts) })
        }
      } else {
        settledKeys.add(key)
        settled.push({ key, entry, result, at: Date.now() })
      }
    }

    if (settled.length) {
      await this.update(async () => {
        const next = new Map(this.entries)
        const statistics = this.copyStatistics()
        let changed = false
        for (const { key, entry, result, at } of settled) {
          if (!next.delete(key)) continue
          changed = true
          if (result === 'accepted') {
            statistics.lastDeliveredAt = at
            if (entry.signal.kind === 'lesson_recall') {
              statistics.lastRecallAt = Math.max(statistics.lastRecallAt ?? 0, entry.signal.occurredAt ?? at)
            }
          } else {
            statistics.droppedByReason[result]++
          }
        }
        if (changed) await this.save(next, statistics)
      })
    }

    if (this.stopped || !this.entries.size) return
    if (!this.enabled()) return 1_000
    const remaining = this.nextEntry(Date.now())
    if (remaining.entry) return 50
    return remaining.earliest === undefined ? undefined : Math.max(25, remaining.earliest - Date.now())
  }
}
