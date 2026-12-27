import assert from 'node:assert/strict'
import { rmSync, writeFileSync, writeSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { connectRunner } from '../../server/dist/distributed/bridge.js'
import { createHub, tokenHash } from '../../server/dist/distributed/hubApp.js'
import { RunnerStore } from '../../server/dist/distributed/runnerStore.js'
import { runDesktopWorkbenchChecks } from './smoke-workbench-hub/desktop-workbench.mjs'
import { base, config, pin, runners, startFixture, until } from './smoke-workbench-hub/fixture.mjs'
import { runMobileAndSettingsChecks } from './smoke-workbench-hub/mobile-and-settings.mjs'
import { verifyPeerHandoff } from './smoke-workbench-hub/peer-handoff.mjs'

async function verify() {
  let hub
  let browser
  try {
    await Promise.all(runners.map(startFixture))
    const specs = runners.map(({ id, name, token }) => ({ id, name, tokenHash: tokenHash(token) }))
    const runnersFile = path.join(base, 'runners.json')
    writeFileSync(runnersFile, JSON.stringify(specs.slice(1)))
    hub = await createHub(config, specs, 'local', undefined, undefined, new RunnerStore(runnersFile))
    const url = await hub.listen({ host: process.env.AIVEOS_BROWSER_HUB_HOST || '127.0.0.1', port: 0 })
    const hubUrl = url.replace('http:', 'ws:')
    function startBridge(runner) {
      runner.stop = connectRunner({
        hubUrl,
        runnerId: runner.id,
        token: runner.token,
        localUrl: runner.localUrl,
        serviceToken: runner.serviceToken,
      })
    }
    runners.forEach(startBridge)
    const auth = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    })
    assert.ok(auth.ok)
    const cookie = auth.headers.get('set-cookie').split(';')[0]
    const online = async (id) =>
      (await (await fetch(`${url}/api/runners`, { headers: { cookie } })).json()).data.find(
        (runner) => runner.id === id,
      ).online
    await until(async () => (await online('local')) && (await online('build')), 'both reverse links')

    browser = await chromium.launch({
      channel: process.env.AIVEOS_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
    })
    const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
    // This part observes native WS frames, including when the Runner is incapable of direct connections.
    await context.addInitScript(() => {
      Reflect.deleteProperty(window, 'RTCPeerConnection')
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    const errors = []
    const terminalReady = new Map()
    const terminalInputs = []
    const terminalOutput = new Map()
    const terminalExit = new Set()
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('websocket', (socket) => {
      const match = /^\/r\/([^/]+)\/ws\/terminal$/.exec(new URL(socket.url()).pathname)
      if (!match) return
      const [, id] = match
      socket.on('framesent', ({ payload }) => {
        const frame = JSON.parse(payload.toString())
        if (frame.type === 'input') terminalInputs.push({ runner: id, data: frame.data })
      })
      socket.on('framereceived', ({ payload }) => {
        const frame = JSON.parse(payload.toString())
        if (frame.type === 'ready') terminalReady.set(id, frame)
        if (frame.type === 'output' || frame.type === 'snapshot') {
          terminalOutput.set(id, (terminalOutput.get(id) ?? '') + frame.data)
        }
        if (frame.type === 'exit') terminalExit.add(id)
      })
    })

    const { sidebar } = await runDesktopWorkbenchChecks({
      page,
      context,
      url,
      online,
      startBridge,
      terminalReady,
      terminalInputs,
      terminalOutput,
      terminalExit,
    })
    await runMobileAndSettingsChecks({ browser, context, page, sidebar, url, online, startBridge, errors })
    await context.close()

    await verifyPeerHandoff(browser, url, runners[1], async (check) => {
      const runner = runners[1]
      const controls = [...hub.websocketServer.clients].filter((socket) => socket.protocol === 'aiveos-runner-v1')
      assert.ok(controls.length)
      const block = (request, socket) => {
        if (request.url === '/runner/connect' && request.headers['x-runner-id'] === runner.id) socket.destroy()
      }
      hub.server.prependListener('upgrade', block)
      try {
        for (const socket of controls) socket.terminate()
        await until(async () => !(await online(runner.id)), 'Runner control link offline')
        await delay(5500)
        await check()
      } finally {
        hub.server.off('upgrade', block)
      }
      await until(() => online(runner.id), 'control link recovered', 15_000)
      await delay(250)
      console.log('Direct terminal survived loss and recovery of the Runner control link.')
    })
  } finally {
    await browser?.close()
    for (const runner of runners) runner.stop?.()
    await hub?.close()
    await Promise.all(runners.map(({ app }) => app?.close()))
    const tempRoot = path.resolve(os.tmpdir())
    const relative = path.relative(tempRoot, path.resolve(base))
    assert.match(relative, /^aiveos-browser-hub-[^\\/]+$/)
    rmSync(base, { force: true, recursive: true })
  }
}

try {
  await verify()
  writeSync(
    1,
    'Production browser, Hub login, chat, approvals, reconnect, scoped files, PTYs, mobile layout and Runner workbench preferences passed.\n',
  )
  process.exitCode = 0
} catch (error) {
  writeSync(2, `${error.stack ?? error}\n`)
  process.exitCode = 1
}

// ConPTY can retain native handles after both shells have exited and all services have closed.
if (process.platform === 'win32') process.exit(process.exitCode)
