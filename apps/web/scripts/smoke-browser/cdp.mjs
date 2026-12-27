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

export function createCdpHarness({ browserPath, port, headed, profilePrefix, focusEmulation = false }) {
  const profile = mkdtempSync(path.join(tmpdir(), profilePrefix))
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
  }

  // Guarded, because the two calls at the bottom of the entrypoint are not
  // exclusive: `finish(1, ...)` schedules its exit but does not stop the
  // module, so the success path used to run as well and print
  // "FAIL: 1 problem(s)" immediately followed by "PASS". The exit code was then
  // a race between the two timers, which is the worst kind of green.
  let finishing = false
  const finish = (code, message) => {
    if (finishing) return
    finishing = true
    console.log(message)
    cleanup()
    setTimeout(() => process.exit(code), 200)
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

  /** Evaluate an expression in the page and return its JSON value. */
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
    if (focusEmulation) {
      // The window never actually gets focus in headless, and keys dispatched
      // to the terminal (step 5) are dropped without this.
      await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    }
  }

  return { failures, consoleErrors, connect, send, evaluate, waitFor, cleanup, finish }
}
