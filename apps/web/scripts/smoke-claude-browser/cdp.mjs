import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { WebSocket } from 'ws'

const CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
]

export function findBrowserPath() {
  return CANDIDATES.find((p) => existsSync(p))
}

/** Type into the composer the way React notices — the native setter, not `value =`. */
export const typeInto = (text) => `
  (() => {
    const el = document.querySelector('textarea')
    if (!el) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(text)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()
`

export const STOP_BUTTON = `!!document.querySelector('button[aria-label="中断当前任务"]')`
export const SEND_BUTTON = `!!document.querySelector('button[aria-label="发送"]')`

/**
 * One radio card in the new-session sheet, found by its hint line.
 *
 * Scoped by hint rather than by label because `完全访问` is also a composer
 * option and the provider names also appear on session cards — the hints are
 * the only strings unique to this sheet.
 */
export const sheetCard = (hint) => `
  [...document.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(hint)}))
`

/**
 * The provider radio inside the sheet's 代理 field.
 *
 * Scoped to that field because the sheet is an overlay: the session list is
 * still in the DOM behind it, and every Claude session card there carries the
 * provider's name too. An unscoped match clicks the card — navigating into a
 * session and leaving the sheet behind.
 */
export const providerOption = (name) => `
  (() => {
    const label = [...document.querySelectorAll('div')].find(
      d => d.children.length === 0 && d.textContent.trim() === '代理'
    )
    const field = label?.parentElement
    if (!field) return null
    return [...field.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(name)})) ?? null
  })()
`

/** The newest turn as the server sees it — the reloaded page's own view is not evidence. */
export const readLiveTurn = `
  fetch('/api/sessions/' + location.pathname.split('/').pop(), { credentials: 'include' })
    .then(r => r.json())
    .then(t => {
      const turns = t.turns ?? []
      const last = turns[turns.length - 1]
      return last
        ? { id: last.id, status: last.status, items: (last.items ?? []).length, turns: turns.length, sessionStatus: t.session?.status }
        : { turns: 0 }
    })
`

export function createClaudeCdpHarness({ browserPath, port, headed, probePath }) {
  const profile = mkdtempSync(path.join(tmpdir(), 'aiveos-claude-smoke-'))
  const browser = spawn(
    browserPath,
    [
      ...(headed ? [] : ['--headless=new']),
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=390,844', // iPhone 14 Pro logical size
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  const failures = []
  const consoleErrors = []
  let cdp
  let seq = 0
  const pending = new Map()

  const cleanup = () => {
    try {
      cdp?.close()
    } catch {
      /* already closed */
    }
    browser.kill()
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {
      /* windows file locks; harmless */
    }
    try {
      rmSync(probePath, { force: true })
    } catch {
      /* left behind only if the turn never ran */
    }
  }

  // Guarded: the two calls at the bottom are not exclusive, so without this the
  // success path would print "PASS" right after a failure and the exit code would
  // be a race between two timers.
  let finishing = false
  const finish = (code, message) => {
    if (finishing) return
    finishing = true
    console.log(message)
    cleanup()
    setTimeout(() => process.exit(code), 200)
  }

  /** Record a pass/fail without throwing, so one broken step does not hide the rest. */
  const check = (name, ok, detail) => {
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
    if (!ok) failures.push(name)
  }

  async function findTarget() {
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`)
        const targets = await res.json()
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        if (page) return page
      } catch {
        /* browser still starting */
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error('browser did not expose a debugging target')
  }

  function send(method, params = {}) {
    const id = ++seq
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      cdp.send(JSON.stringify({ id, method, params }))
      setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`${method} timed out`))
      }, 30_000)
    })
  }

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (result.exceptionDetails) {
      throw new Error(`page threw: ${result.exceptionDetails.exception?.description ?? 'unknown'}`)
    }
    return result.result.value
  }

  async function waitFor(expression, description, timeoutMs = 15_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        if (await evaluate(expression)) return true
      } catch {
        /* page may be mid-navigation */
      }
      await new Promise((r) => setTimeout(r, 200))
    }
    failures.push(`timed out waiting for ${description}`)
    return false
  }

  /**
   * Open the new-session sheet, and do not return until it is really there.
   *
   * Waiting on the text `新建会话` is not enough: that is also the ARIA label of
   * the button that opens it, so the wait passes on the button itself and the
   * next click lands on whatever the list happens to show. `权限范围` is a label
   * only the sheet renders.
   */
  async function openNewSessionSheet() {
    for (let i = 0; i < 20; i++) {
      await evaluate(`document.querySelector('button[aria-label="新建会话"]')?.click()`)
      await new Promise((r) => setTimeout(r, 400))
      if (await evaluate(`document.body.innerText.includes('权限范围')`)) return true
    }
    failures.push('timed out waiting for the new-session sheet')
    return false
  }

  const sessionId = () => evaluate(`location.pathname.split('/').pop()`)

  async function connect() {
    const target = await findTarget()
    cdp = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 })

    await new Promise((resolve, reject) => {
      cdp.once('open', resolve)
      cdp.once('error', reject)
    })

    cdp.on('message', (raw) => {
      const msg = JSON.parse(raw.toString())
      if (msg.id && pending.has(msg.id)) {
        const waiter = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) waiter.reject(new Error(msg.error.message))
        else waiter.resolve(msg.result)
        return
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails
        failures.push(`uncaught: ${d.exception?.description ?? d.text}`)
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '))
      }
      if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
        consoleErrors.push(msg.params.entry.text)
      }
    })

    await send('Runtime.enable')
    await send('Log.enable')
    await send('Page.enable')
  }

  return {
    failures,
    consoleErrors,
    check,
    connect,
    send,
    evaluate,
    waitFor,
    openNewSessionSheet,
    sessionId,
    cleanup,
    finish,
  }
}
