import { existsSync, readFileSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AgentEvent } from '@aiveos/protocol'
import type { ClaudeProvider } from '../../src/claude/ClaudeProvider.js'

export interface CheckResult {
  name: string
  ok: boolean
  detail?: string
}

export interface TestHarness {
  provider: ClaudeProvider
  results: CheckResult[]
  events: AgentEvent[]
  check: (name: string, ok: boolean, detail?: string) => void
  since: (mark: number) => AgentEvent[]
  of: <K extends AgentEvent['kind']>(list: AgentEvent[], kind: K) => Extract<AgentEvent, { kind: K }>[]
  waitFor: (pred: () => boolean, ms: number, what: string, fatal?: boolean) => Promise<boolean>
}

export function createHarness(provider: ClaudeProvider): TestHarness {
  const results: CheckResult[] = []
  const check = (name: string, ok: boolean, detail?: string): void => {
    results.push({ name, ok, detail })
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  }

  const events: AgentEvent[] = []
  provider.subscribe((e) => events.push(e))
  const since = (mark: number): AgentEvent[] => events.slice(mark)
  const of = <K extends AgentEvent['kind']>(list: AgentEvent[], kind: K): Extract<AgentEvent, { kind: K }>[] =>
    list.filter((e) => e.kind === kind) as Extract<AgentEvent, { kind: K }>[]

  /** Returns whether the predicate held; `fatal` decides if a timeout is a failure. */
  async function waitFor(pred: () => boolean, ms: number, what: string, fatal = true): Promise<boolean> {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (pred()) return true
      await sleep(250)
    }
    if (fatal) check(`timed out waiting for ${what}`, false, `${ms}ms`)
    return false
  }

  return { provider, results, events, check, since, of, waitFor }
}

export function textsOf(items: { kind: string; [k: string]: unknown }[]): string[] {
  return items
    .filter((i) => i.kind === 'message' && (i as { role?: unknown }).role === 'assistant')
    .map((i) => String((i as { text?: unknown }).text))
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/**
 * The efforts the CLI recorded for a session, straight out of its own JSONL.
 *
 * The transcript lives under a directory name the CLI derives from the cwd, so
 * the file is found by id rather than by path. Deliberately reads the CLI's
 * file and not `getSessionMessages()`: the point is a record we did not write.
 */
export function effortStamps(sessionId: string): string[] {
  const root = path.join(os.homedir(), '.claude', 'projects')
  const found: string[] = []
  for (const dir of readdirSync(root)) {
    const file = path.join(root, dir, `${sessionId}.jsonl`)
    if (!existsSync(file)) continue
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const match = /"effort":"([a-z]+)"/.exec(line)
      if (match) found.push(match[1])
    }
  }
  return found
}

export async function rejects(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn()
    return false
  } catch {
    return true
  }
}
