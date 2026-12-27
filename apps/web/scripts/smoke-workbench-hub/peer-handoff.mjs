import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { base, pin, send, threadId, until } from './fixture.mjs'

export async function verifyPeerHandoff(browser, url, runner, interrupt) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const peerPath = `/r/${runner.id}/api/workbench/peer`
  const gate = Promise.withResolvers()
  let blockOffers = false
  let peerId
  let readyChat
  let chatOnHub
  let terminalOnHub
  const terminalReady = []
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', async (response) => {
    if (new URL(response.url()).pathname === peerPath && response.ok()) peerId = (await response.json()).id
  })
  page.on('websocket', (socket) => {
    const pathname = new URL(socket.url()).pathname
    if (pathname === `/r/${runner.id}/ws`) {
      socket.on('framereceived', ({ payload }) => {
        if (JSON.parse(payload.toString()).type === 'hello') readyChat = socket
      })
      socket.on('framesent', ({ payload }) => {
        if (JSON.parse(payload.toString()).type === 'startTurn') chatOnHub = socket
      })
    } else if (pathname === `/r/${runner.id}/ws/terminal`) {
      socket.on('framereceived', ({ payload }) => {
        const frame = JSON.parse(payload.toString())
        if (frame.type !== 'ready') return
        terminalReady.push(frame)
        terminalOnHub = socket
      })
    }
  })
  await page.route(`**${peerPath}`, async (route) => {
    await gate.promise
    if (blockOffers) await route.abort()
    else await route.continue()
  })

  const markerFile = 'handoff.txt'
  const markerPath = path.join(base, runner.id, markerFile)
  writeFileSync(markerPath, '')
  const expectedMarkers = []
  async function writeMarker(marker) {
    const input = page.locator('.xterm:visible .xterm-helper-textarea')
    await input.focus()
    await page.keyboard.type(`echo ${marker} >> ${markerFile}`)
    await page.keyboard.press('Enter')
    expectedMarkers.push(marker)
    const markers = () =>
      readFileSync(markerPath, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((line) => line.trim())
    await until(() => markers().includes(marker), `terminal executed ${marker}`)
    assert.deepEqual(markers(), expectedMarkers)
  }

  try {
    await page.goto(`${url}/workbench?runner=${runner.id}&thread=${threadId}`)
    await page.locator('#login-pin').fill(pin)
    await page.getByRole('button', { name: '连接', exact: true }).click()
    const pane = page
      .locator('.workbench-panes')
      .getByRole('region', { name: `会话 · ${runner.name} · ${runner.name}` })
    const prompts = ['handoff-before', 'handoff-direct', 'handoff-fallback']
    await send(pane, prompts[0], `${runner.name} 回复 ${prompts[0]}`)
    await page.getByRole('button', { name: '终端抽屉', exact: true }).click()
    await until(() => Boolean(chatOnHub && terminalOnHub), 'chat and terminal opened over Hub')
    const initialChat = chatOnHub
    const initialTerminal = terminalOnHub
    const initialPty = terminalReady[0]
    await writeMarker('before-direct')

    gate.resolve()
    await until(
      () => peerId && initialChat.isClosed() && initialTerminal.isClosed(),
      'open chat and terminal handed off to WebRTC',
      35_000,
    )
    await until(() => runner.terminals.at(-1)?.id === initialPty.id, 'direct terminal requested the original PTY')
    await send(pane, prompts[1], `${runner.name} 回复 ${prompts[1]}`)
    assert.equal(chatOnHub, initialChat, 'chat command used WebRTC')
    await writeMarker('over-direct')
    const quotaRequests = []
    page.on('request', (request) => {
      if (request.url().includes('/providers/codex/quota?refresh=1')) quotaRequests.push(request.url())
    })
    await pane.getByRole('button', { name: '账号剩余额度 73%' }).click()
    await page.getByRole('button', { name: '刷新额度' }).click()
    await page.getByRole('dialog', { name: '账号额度' }).getByText('61%', { exact: true }).waitFor()
    assert.equal(quotaRequests.length, 0, 'quota refresh used WebRTC')
    await page.keyboard.press('Escape')
    await interrupt(async () => writeMarker('during-control-outage'))
    assert.equal(terminalReady.length, 1, 'terminal stayed off the HTTP/WS tunnel')

    blockOffers = true
    const dropped = await page.request.delete(`${url}${peerPath}/${peerId}`)
    assert.ok(dropped.ok(), `retiring the direct peer returned ${dropped.status()}`)
    await until(() => terminalReady.length > 1, 'terminal returned to Hub', 20_000)
    assert.equal(terminalReady.at(-1).id, initialPty.id)
    assert.equal(terminalReady.at(-1).pid, initialPty.pid)
    await until(() => readyChat && readyChat !== initialChat && !readyChat.isClosed(), 'chat returned to Hub', 20_000)
    await send(pane, prompts[2], `${runner.name} 回复 ${prompts[2]}`)
    assert.notEqual(chatOnHub, initialChat, 'chat command used the Hub tunnel after disconnect')
    await writeMarker('after-direct')
    const received = runner.sent.flatMap((message) =>
      message.type === 'startTurn' ? message.input.filter(({ type }) => type === 'text').map(({ text }) => text) : [],
    )
    for (const prompt of prompts) assert.equal(received.filter((text) => text === prompt).length, 1)
    assert.deepEqual(errors, [])
    console.log('WebRTC handoff, P2P chat and terminal, and Hub fallback passed.')
  } finally {
    gate.resolve()
    await context.close()
  }
}
