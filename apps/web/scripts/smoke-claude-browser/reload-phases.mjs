import { existsSync, readFileSync } from 'node:fs'
import { readLiveTurn, SEND_BUTTON, STOP_BUTTON, typeInto } from './cdp.mjs'

export async function runAuthenticate(ctx, { base, pin }) {
  const { send, evaluate, waitFor, finish } = ctx

  // ------------------------------------------------------- 0. authenticate
  await send('Page.navigate', { url: `${base}/` })
  await waitFor(`!!document.querySelector('input')`, 'login form')
  const loginResult = await evaluate(`
    fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ pin: ${JSON.stringify(pin)} })
    }).then(r => r.status)
  `)
  if (loginResult !== 200) {
    finish(1, `FAIL: login returned ${loginResult}`)
  }
}

export async function runCreateClaudeSession(ctx, { base }) {
  const { send, evaluate, waitFor, check, sessionId } = ctx

  // --------------------------------- 1. create a Claude session from the UI
  console.log('\n=== 1. create a Claude session ===')
  await send('Page.navigate', { url: `${base}/` })
  await waitFor(`document.body.innerText.includes('会话')`, 'sessions screen')

  const providerName = await evaluate(`
    fetch('/api/providers', { credentials: 'include' })
      .then(r => r.json())
      .then(p => (p.data.find(x => x.id === 'claude') ?? {}).displayName ?? '')
  `)
  check('the API reports a Claude provider', Boolean(providerName), providerName)

  await evaluate(`document.querySelector('button[aria-label="新建会话"]')?.click()`)
  const sheetOpen = await waitFor(`document.body.innerText.includes('新建会话')`, 'new session sheet')

  // The provider selector is the whole point of this release: before it, the
  // sheet could only ever create the provider hardcoded at the call site.
  const picked = await evaluate(`
    (() => {
      const label = [...document.querySelectorAll('div')].find(
        d => d.children.length === 0 && d.textContent.trim() === '代理'
      )
      const field = label?.parentElement
      if (!field) return 'no 代理 field'
      const option = [...field.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(providerName)}))
      if (!option) return 'no Claude option'
      option.click()
      return 'clicked'
    })()
  `)
  check('the sheet offers a provider choice', picked === 'clicked', picked)

  if (sheetOpen && picked === 'clicked') {
    // The click above only reaches the session on the NEXT render — `create()`
    // reads its value from the closure it was rendered with.
    await new Promise((r) => setTimeout(r, 300))
    const selected = await evaluate(`
      [...document.querySelectorAll('button')].some(
        b => b.textContent.includes(${JSON.stringify(providerName)}) && b.textContent.includes('✓')
      )
    `)
    check('the Claude option is the selected one', selected)

    await evaluate(`
      [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '开始')?.click()
    `)
    const inChat = await waitFor(`location.pathname.startsWith('/chat/')`, 'chat screen', 25_000)
    check('a session was created and opened', inChat, inChat ? await sessionId() : 'timed out')
    if (!inChat) throw new Error('cannot continue without a session')
  } else {
    throw new Error('cannot continue without the new-session sheet')
  }

  const id = await sessionId()
  const summary = await evaluate(
    `fetch('/api/sessions/${id}', { credentials: 'include' }).then(r => r.json()).then(t => ({ provider: t.session?.provider, cwd: t.session?.cwd }))`,
  )
  check('the new session belongs to Claude', summary.provider === 'claude', summary.provider)

  await waitFor(`!!document.querySelector('textarea')`, 'composer', 25_000)
  return { id, providerName, summary }
}

export async function runReloadMidTurn(ctx, { base, id }) {
  const { send, evaluate, waitFor, check } = ctx

  // ------------------------------- 2. reload in the middle of a long turn
  console.log('\n=== 2. reload mid-turn ===')
  await evaluate(typeInto(`运行这条 shell 命令，等它跑完再说话：sleep 45`))
  await new Promise((r) => setTimeout(r, 250))
  await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)

  const started = await waitFor(STOP_BUTTON, 'the turn to start (stop button)', 30_000)
  check('the turn started', started)

  // Let a couple of items land, so the reload has something to restore.
  await new Promise((r) => setTimeout(r, 6000))
  const before = await evaluate(readLiveTurn)
  check('the server has a running turn before the reload', before.status === 'inProgress', JSON.stringify(before))

  // ---- the reload itself ----
  await send('Page.navigate', { url: `${base}/chat/${id}` })
  await waitFor(
    `document.body.innerText.includes('会话') || !!document.querySelector('textarea')`,
    'chat screen after reload',
    25_000,
  )

  const stopBack = await waitFor(STOP_BUTTON, 'the stop button to come back after the reload', 20_000)
  // This is the assertion the `lastTurn` fix in ClaudeProvider exists for. Without
  // it the page lands with `turnId: null`, the Composer still renders a stop
  // button (it keys off `running`, not the id) and the click is a silent no-op.
  check('the reloaded page still offers a stop button', stopBack)

  const after = await evaluate(readLiveTurn)
  check('the turn is still running on the server', after.status === 'inProgress', JSON.stringify(after))
  check('the reload did not lose the turn id', after.id === before.id, `${before.id} -> ${after.id}`)
  check('the reloaded page has the transcript back', after.items > 0, `${after.items} items`)

  const stopWorks = await evaluate(`
    (() => {
      const btn = document.querySelector('button[aria-label="中断当前任务"]')
      if (!btn) return false
      btn.click()
      return true
    })()
  `)
  check('the stop button is clickable', stopWorks)

  if (stopWorks) {
    // A click that does nothing is indistinguishable from a slow interrupt, so
    // wait on the server's own verdict rather than on the button disappearing.
    let stopped = null
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      const t = await evaluate(readLiveTurn)
      if (t.status && t.status !== 'inProgress') {
        stopped = t
        break
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    // If the restored turn id were wrong, the stop would have targeted nothing
    // and the turn would still be inProgress when this deadline passed.
    check(
      'the restored stop button really stopped the turn',
      stopped?.status === 'interrupted',
      stopped ? stopped.status : 'still inProgress',
    )
  }
}

export async function runApprovalReload(ctx, { base, id, cwd, probePath }) {
  const { send, evaluate, waitFor, check } = ctx

  // ------------------------- 3. an approval must survive a reload too
  console.log('\n=== 3. pending approval survives a reload ===')
  await waitFor(SEND_BUTTON, 'an idle composer', 60_000)

  await evaluate(typeInto(`在目录 ${cwd} 下创建文件 aiveos-reload-probe.txt，内容只有一行 hello`))
  await new Promise((r) => setTimeout(r, 250))
  await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)

  const sheetShown = await waitFor(`document.body.innerText.includes('等待你的授权')`, 'approval sheet', 90_000)
  check('a write reaches the approval sheet', sheetShown)

  if (sheetShown) {
    // The turn is suspended inside `canUseTool` right now. Reload.
    await send('Page.navigate', { url: `${base}/chat/${id}` })
    await waitFor(`!!document.querySelector('textarea')`, 'chat screen after reload', 25_000)

    const stillShown = await waitFor(
      `document.body.innerText.includes('等待你的授权')`,
      'the approval sheet to be replayed after the reload',
      20_000,
    )
    // Without the hub's replay the session is stuck forever: the sheet is gone,
    // nothing can answer the request, and the turn never completes.
    check('the approval sheet is replayed to the reloaded page', stillShown)

    if (stillShown) {
      const accepted = await evaluate(`
        (() => {
          const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('允许'))
          if (!btn) return false
          btn.click()
          return true
        })()
      `)
      check('the replayed sheet still has an allow button', accepted)

      const dismissed = await waitFor(
        `!document.body.innerText.includes('等待你的授权')`,
        'the sheet to dismiss',
        30_000,
      )
      check('the answer reached the backend', dismissed)

      // The real proof: the file the approval was for exists on disk. Checked
      // from Node, after the browser part, so a passing page cannot fake it.
      let wrote = null
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline && !existsSync(probePath)) {
        await new Promise((r) => setTimeout(r, 1000))
      }
      if (existsSync(probePath)) wrote = readFileSync(probePath, 'utf8').trim()
      check('the approved write actually landed on disk', wrote === 'hello', JSON.stringify(wrote))
    }
  }
}
