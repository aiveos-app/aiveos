import { existsSync, readFileSync, rmSync } from 'node:fs'
import { providerOption, SEND_BUTTON, sheetCard, typeInto } from './cdp.mjs'

export async function runAskUserQuestionPhase(ctx) {
  const { evaluate, waitFor, check } = ctx

  // --------------------- 3b. a question must be answerable, not dismissable
  //
  // Reported from the phone as "claude 确实 askuser 问题": `AskUserQuestion`
  // arrives through the same callback as a permission request, so the sheet
  // offered 允许 / 拒绝 — and allowing it resolved the tool with no answer
  // attached, which the CLI reports to the model as "The user did not answer
  // the questions." A form that merely submits is not the fix; the model naming
  // the option the test tapped is. Nothing weaker distinguishes "the answer got
  // through" from "the tap looked like it worked".
  console.log('\n=== 3b. the agent asks a question and the form answers it ===')
  await waitFor(SEND_BUTTON, 'an idle composer', 60_000)

  await evaluate(
    typeInto(
      '用 AskUserQuestion 工具问我更喜欢哪个颜色。只问一个问题，选项只能有两个，' +
        'label 必须正好是 Red 和 Blue。拿到我的回答后只回复一行：COLOUR=<我选的那个 label>',
    ),
  )
  await new Promise((r) => setTimeout(r, 250))
  await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)

  const formShown = await waitFor(`document.body.innerText.includes('等待你的回答')`, 'the question form', 90_000)
  check('a question opens a form rather than a permission sheet', formShown)

  if (formShown) {
    // Matched with `includes`, not `startsWith`: an option row renders its
    // state glyph (○ / ●) before the label, so its text begins with "○". The
    // labels are dumped on failure so a mismatch says what it actually saw
    // rather than just "false" — the difference between "the agent worded the
    // options differently" and "the options did not render" is the whole
    // diagnosis, and this check cannot tell them apart on a bare boolean.
    const shape = await evaluate(`
      (() => {
        const labels = [...document.querySelectorAll('button')].map(b => b.textContent.trim())
        return {
          labels,
          red: labels.some(t => t.includes('Red')),
          blue: labels.some(t => t.includes('Blue')),
          verdict: labels.some(t => t.startsWith('允许')),
          submitDisabled: (() => {
            const s = [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('提交'))
            return s ? s.disabled : null
          })(),
        }
      })()
    `)
    check('the form shows the options the agent offered', shape.red && shape.blue, JSON.stringify(shape.labels))
    check('and no verdict button to mistake for an answer', !shape.verdict)
    check('submitting is blocked until something is chosen', shape.submitDisabled === true)

    const tapped = await evaluate(`
      (() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Blue'))
        if (!btn) return false
        btn.click()
        return true
      })()
    `)
    check('an option can be tapped', tapped)

    const submitted = await evaluate(`
      (() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('提交'))
        if (!btn) return 'no submit button'
        if (btn.disabled) return 'still disabled after choosing'
        btn.click()
        return true
      })()
    `)
    check('the form submits once a choice is made', submitted === true, String(submitted))

    const dismissed = await waitFor(`!document.body.innerText.includes('等待你的回答')`, 'the form to close', 30_000)
    check('the answer reached the backend', dismissed)

    const replied = await waitFor(
      `document.body.innerText.includes('COLOUR=Blue')`,
      'the model to name the option that was tapped',
      120_000,
    )
    check('the model received the choice instead of a shrug', replied)
  }
}

export async function runFullAccessPhase(ctx, { base, providerName, cwd, openProbePath }) {
  const { send, evaluate, waitFor, check, openNewSessionSheet, sessionId } = ctx

  // ------------------------------------- 4. 完全访问 must stay 完全访问
  //
  // The bug this phase exists for, reported from the phone: create a session
  // with 完全访问 and approval sheets keep appearing anyway. Nothing was wrong
  // with the mode mapping — the composer's picker held its own card, started on
  // 按需确认, and had no way to learn the session's, so the FIRST message sent
  // the guarded pair and silently downgraded the session the user had just
  // configured.
  //
  // That is a UI wiring failure, which is exactly the class the provider-level
  // script (`test-claude.ts` phase 3b) cannot see: it drives `startTurn`
  // directly and never renders a picker. So it has to be asserted here, and the
  // picker's own label is the thing to assert — a passing file write alone
  // would also pass if the user had manually re-selected the card.
  console.log('\n=== 4. 完全访问 survives the trip through the UI ===')
  rmSync(openProbePath, { force: true })

  await send('Page.navigate', { url: `${base}/` })
  await waitFor(`!!document.querySelector('button[aria-label="新建会话"]')`, 'sessions screen')
  const sheetUp = await openNewSessionSheet()
  check('the new-session sheet opens', sheetUp)

  // One click per round trip, exactly as phase 1 does it. Clicking the provider
  // and the sandbox card inside a single `evaluate` does not work: the provider
  // click re-renders the sheet, and a node reference taken before that click is
  // stale by the time it is clicked.
  const claudePicked = await evaluate(`
    (() => {
      const btn = ${providerOption(providerName)}
      if (!btn) return 'no Claude option'
      btn.click()
      return 'clicked'
    })()
  `)
  check('the sheet offers a provider choice', claudePicked === 'clicked', claudePicked)
  await new Promise((r) => setTimeout(r, 300))

  const openPicked = await evaluate(`
    (() => {
      const btn = ${sheetCard('不限目录、不限联网')}
      if (!btn) return 'no 完全访问 card'
      btn.click()
      return 'clicked'
    })()
  `)
  check('the sheet offers the 完全访问 card', openPicked === 'clicked', openPicked)

  if (openPicked === 'clicked') {
    // The card is a radio: if it did not register, `create()` sends the sheet's
    // default pair and this whole phase proves nothing.
    await new Promise((r) => setTimeout(r, 300))
    const cardSelected = await evaluate(`
      [...document.querySelectorAll('button')].some(
        b => b.textContent.includes('不限目录、不限联网') && b.textContent.includes('✓')
      )
    `)
    check('the 完全访问 card is the selected one', cardSelected)

    await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '开始')?.click()`)
    const opened = await waitFor(`location.pathname.startsWith('/chat/')`, 'the new chat screen', 25_000)
    check('a 完全访问 session opens', opened)
    if (!opened) throw new Error('cannot continue without the 完全访问 session')

    const openId = await sessionId()
    const reported = await evaluate(
      `fetch('/api/sessions/${openId}', { credentials: 'include' }).then(r => r.json()).then(t => ({ sandbox: t.session?.sandbox, policy: t.session?.approvalPolicy }))`,
    )
    check(
      'the session reports 完全访问',
      reported.sandbox === 'danger-full-access' && reported.policy === 'never',
      `${reported.sandbox}/${reported.policy}`,
    )

    await waitFor(`!!document.querySelector('textarea')`, 'composer', 25_000)
    // The label the user actually reads. If the picker did not seed from the
    // session it says 按需确认 here, and the very next send downgrades.
    const pickerLabel = await evaluate(`document.querySelector('[aria-label="权限"]')?.textContent?.trim() ?? ''`)
    check('the permission picker opens on 完全访问, not the default', pickerLabel.includes('完全访问'), pickerLabel)

    // The menu itself, because the trigger only shows the selected label: a
    // Codex session gets three items and a Claude one four, and 自动判断 must
    // appear only here. A synthetic click opens a Radix Select — its trigger
    // treats a click with no preceding pointerdown as touch, which is the same
    // reason every other `.click()` in this file works.
    await evaluate(`document.querySelector('[aria-label="权限"]')?.click()`)
    await new Promise((r) => setTimeout(r, 400))
    const menu = await evaluate(`[...document.querySelectorAll('[role="option"]')].map((o) => o.textContent.trim())`)
    check(
      'the permission menu offers all four rungs, 自动判断 included',
      Array.isArray(menu) && menu.length === 4 && menu.some((t) => t.includes('自动判断')),
      JSON.stringify(menu),
    )
    // Escape, not a click on an item: picking one would change the very
    // permission this phase is about to send with.
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await new Promise((r) => setTimeout(r, 300))
    const stillOpen = await evaluate(`document.querySelectorAll('[role="option"]').length`)
    check('and the menu closes without changing the selection', stillOpen === 0, `${stillOpen} options left open`)

    await evaluate(typeInto(`在目录 ${cwd ?? ''} 下创建文件 aiveos-full-access-probe.txt，内容只有一行 open`))
    await new Promise((r) => setTimeout(r, 250))
    await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)

    // A sheet would show up while the write is being attempted, so watch the
    // whole turn: no sheet at any point, and the file really lands.
    let sawSheet = false
    let wrote = null
    const deadline = Date.now() + 120_000
    while (Date.now() < deadline) {
      if (await evaluate(`document.body.innerText.includes('等待你的授权')`)) sawSheet = true
      if (existsSync(openProbePath)) {
        wrote = readFileSync(openProbePath, 'utf8').trim()
        break
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    check('a write under 完全访问 never raises an approval sheet', !sawSheet)
    check('and the write landed on disk anyway', wrote === 'open', JSON.stringify(wrote))

    await evaluate(`fetch('/api/sessions/${openId}', { method: 'DELETE', credentials: 'include' }).then(r => r.status)`)
  }
  rmSync(openProbePath, { force: true })
}

export async function runUsageChipPhase(ctx, { base, id }) {
  const { send, evaluate, waitFor, check } = ctx

  // ------------------------------------------ 5. the usage chip after a turn
  //
  // Both providers have been emitting usage events since the day they were
  // written, and the client's `applyEvent` had no case for them, so the counts
  // went nowhere. The mapping is unit-tested against recorded payloads, but
  // only a real turn proves the four hops together (mapper → hub → store →
  // chip). Both halves of the design are asserted here: nothing is shown before
  // a report — a reloaded page cannot re-derive usage, and a "0" would be a
  // claim — and Claude gets no 本会话累计 row, because it has no such figure
  // and the row would have to be a zero.
  console.log('\n=== 5. the usage chip appears after a turn ===')
  await send('Page.navigate', { url: `${base}/chat/${id}` })
  await waitFor(`!!document.querySelector('textarea')`, 'the composer again', 25_000)
  const idleAgain = await waitFor(
    `!document.querySelector('button[aria-label="中断当前任务"]')`,
    'the session to be idle',
    60_000,
  )
  check('the session is idle before the usage turn', idleAgain)
  const chipBefore = await evaluate(`!!document.querySelector('button[aria-label="查看用量"]')`)
  check('and no chip is shown before a turn reports one', !chipBefore)

  await evaluate(typeInto('只回复两个字：收到'))
  await new Promise((r) => setTimeout(r, 250))
  await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)

  const chipUp = await waitFor(
    `!!document.querySelector('button[aria-label="查看用量"]')`,
    'the usage chip to appear',
    120_000,
  )
  const chipLabel = chipUp
    ? await evaluate(`document.querySelector('button[aria-label="查看用量"]').textContent.trim()`)
    : 'never appeared'
  check('the chip appears once a turn has reported usage', chipUp, chipLabel)

  if (chipUp) {
    // The window is published by both backends, so the percentage is the one
    // figure that means the same thing on either of them.
    check('the chip counts the prompt against the context window', /%/.test(chipLabel), chipLabel)

    await evaluate(`document.querySelector('button[aria-label="查看用量"]').click()`)
    await new Promise((r) => setTimeout(r, 400))
    const sheet = await evaluate(`document.body.innerText`)
    check('the sheet breaks the count down', sheet.includes('上下文占用') && sheet.includes('其中命中缓存'))
    check('and omits the session total Claude cannot report', !sheet.includes('本会话累计'))
    await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '取消')?.click()`)
  }
}

export async function runSlashCommandsPhase(ctx) {
  const { evaluate, waitFor, check } = ctx

  // ------------------------------------- 6. the slash-command menu is the CLI's
  //
  // The list is not ours to invent: it comes from the CLI's own init frame
  // (`slash_commands` minus `terminal_slash_commands`, which the SDK says phone
  // UIs must hide). Which is exactly why it needs a browser check — the chain is
  // four hops long (init frame → `#noteCommands` → `commands.updated` → store →
  // composer), and the unit tests only cover the ends of it.
  //
  // The command to verify is `usage`: `probe-slash.ts` proved the CLI expands it
  // from ordinary prompt text without a model request, so a mis-sent command
  // would be answered instantly and visibly rather than costing a turn.
  console.log('\n=== 6. the command menu comes from the CLI ===')
  await waitFor(SEND_BUTTON, 'an idle composer', 60_000)

  await evaluate(typeInto('/'))
  await new Promise((r) => setTimeout(r, 300))
  // Scoped by shape rather than by position: the rows are the only buttons in
  // the app whose whole label is a slash command.
  const SLASH_ROWS = `[...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /^\\/[a-z][-a-z0-9]*$/.test(t))`
  const allRows = await evaluate(SLASH_ROWS)
  check(
    "typing a slash opens the CLI's command list",
    Array.isArray(allRows) && allRows.length > 5,
    `${allRows.length} rows: ${allRows.slice(0, 4).join(' ')}`,
  )
  // The three the SDK marks terminal-only must not be here. Asserted by absence
  // rather than by count, because the list grows with every CLI release and a
  // baked-in number would fail for no reason.
  const leaked = ['/doctor', '/color', '/reload-plugins'].filter((c) => allRows.includes(c))
  check('and hides the commands bound to the local terminal', leaked.length === 0, leaked.join(' '))
  check('the menu offers /usage', allRows.includes('/usage'))

  await evaluate(typeInto('/mod'))
  await new Promise((r) => setTimeout(r, 300))
  const filtered = await evaluate(SLASH_ROWS)
  check(
    'typing narrows the list',
    Array.isArray(filtered) && filtered.length > 0 && filtered.every((t) => t.startsWith('/mod')),
    filtered.join(' '),
  )

  if (filtered.length > 0) {
    await evaluate(`
      [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(filtered[0])})?.click() ?? null
    `)
    await new Promise((r) => setTimeout(r, 300))
    const box = await evaluate(`document.querySelector('textarea').value`)
    // A trailing space and no send: the command takes arguments (`/model opus`),
    // and a tap must not fire an action the user cannot think about first.
    check('tapping a row fills the box instead of sending', box === `${filtered[0]} `, JSON.stringify(box))
    const closed = await evaluate(SLASH_ROWS)
    check('and the menu closes once the command is named', closed.length === 0, closed.join(' '))
  }

  await evaluate(typeInto(''))
}
