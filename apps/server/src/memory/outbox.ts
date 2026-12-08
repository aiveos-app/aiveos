import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { MemorySignal } from '@aiveos/protocol'
import { signalKey, validateSignal } from './signal.js'

type Result = 'accepted' | 'unbound' | 'rejected' | 'retry'
type Entry = { signal: MemorySignal; createdAt: number }
const capacity = 512
const maxBytes = 2 * 1024 * 1024
const retention = 7 * 24 * 60 * 60 * 1000

export class MemoryOutbox {
  private entries = new Map<string, Entry>()
  private serial: Promise<void>
  private timer?: NodeJS.Timeout
  private delivery?: Promise<void>
  private stopped = false
  private attempts = 0
  private dropped = 0
  private failed = false

  constructor(
    private file: string,
    private deliver: (signal: MemorySignal) => Promise<Result>,
    private report: (code: string) => void,
    private enabled: () => boolean = () => true,
  ) {
    this.serial = this.load()
    this.schedule(0)
  }

  status() {
    return { queued: this.entries.size, capacity, dropped: this.dropped, unavailable: this.failed }
  }

  async enqueue(signals: MemorySignal[]): Promise<number> {
    return this.update(async () => {
      const next = new Map(this.entries)
      let added = 0
      for (const raw of signals) {
        const signal = validateSignal(raw)
        if (!signal || this.stopped || !this.enabled()) continue
        const id = signalKey(signal)
        if (next.has(id)) continue
        if (next.size >= capacity) {
          this.dropped++
          continue
        }
        next.set(id, { signal, createdAt: Date.now() })
        added++
      }
      if (!added) return 0
      await this.save(next)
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

  private async load() {
    try {
      if ((await stat(this.file)).size > maxBytes) throw new Error('queue too large')
      const saved: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      if (!Array.isArray(saved) || saved.length > capacity) throw new Error('invalid queue')
      const entries = new Map<string, Entry>()
      for (const entry of saved) {
        const signal = validateSignal(entry?.signal)
        if (!signal || !Number.isSafeInteger(entry?.createdAt)) throw new Error('invalid queue entry')
        entries.set(signalKey(signal), { signal, createdAt: entry.createdAt })
      }
      this.entries = entries
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      this.failed = true
      this.report('memory_outbox_unreadable')
    }
  }

  private async save(entries: Map<string, Entry>) {
    if (this.failed) throw new Error('memory_outbox_unavailable')
    const temp = `${this.file}.${randomUUID()}.tmp`
    try {
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 })
      await writeFile(temp, JSON.stringify([...entries.values()]), { flag: 'wx', mode: 0o600, flush: true })
      await rename(temp, this.file)
      this.entries = entries
    } catch {
      this.report('memory_outbox_write_failed')
      throw new Error('memory_outbox_write_failed')
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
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
    if (this.stopped || this.timer || this.delivery || this.failed) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.delivery = this.drain()
      void this.delivery.finally(() => {
        this.delivery = undefined
        if (this.entries.size) {
          const delay = this.enabled() ? (this.attempts ? Math.min(60_000, 500 * 2 ** this.attempts) : 50) : 1_000
          this.schedule(delay)
        }
      })
    }, delay).unref()
  }

  private async drain() {
    const [entry] = await this.update(async () => [...this.entries.entries()].slice(0, 1))
    if (!entry || this.stopped || !this.enabled()) return
    const [key, { signal, createdAt }] = entry
    try {
      const result = Date.now() - createdAt > retention ? 'rejected' : await this.deliver(signal)
      if (result === 'retry') {
        this.attempts = Math.min(7, this.attempts + 1)
        return
      }
      await this.update(async () => {
        const next = new Map(this.entries)
        next.delete(key)
        await this.save(next)
      })
      this.attempts = 0
      if (result !== 'accepted') this.dropped++
    } catch {
      this.attempts = Math.min(7, this.attempts + 1)
    }
  }
}
