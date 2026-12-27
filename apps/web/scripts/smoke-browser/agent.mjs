export async function runAgentTurnAndApproval(ctx, { base }) {
  const { send, evaluate, waitFor, failures } = ctx

  // ---- 7. create a session from the UI and drive a real turn ----
  // The point of the whole app: type on a phone, watch the agent stream back.
  await send('Page.navigate', { url: `${base}/` })
  await waitFor(`document.body.innerText.includes('会话')`, 'sessions screen')

  const openedSheet = await evaluate(`
    (() => {
      const fab = document.querySelector('button[aria-label="新建会话"]')
      if (!fab) return false
      fab.click()
      return true
    })()
  `)
  if (!openedSheet) {
    failures.push('new-session button missing')
  } else if (await waitFor(`document.body.innerText.includes('新建会话')`, 'new session sheet')) {
    // Pick the strictest approval policy so a shell command is guaranteed to
    // need a human. Without this the agent may just answer.
    const choseStrict = await evaluate(`
      (() => {
        const el = [...document.querySelectorAll('button')].find(b => b.textContent.includes('严格'))
        if (!el) return false
        el.click()
        return true
      })()
    `)
    if (!choseStrict) console.log('  (warning: could not select the strict approval policy)')

    // `create()` reads `approvalPolicy` from its render closure, so the 开始
    // button must not be clicked until the click above has re-rendered —
    // otherwise the session is created with the previous policy and no
    // approval is ever requested.
    await new Promise((r) => setTimeout(r, 300))
    const strictSelected = await evaluate(`
      [...document.querySelectorAll('button')].some(b => b.textContent.includes('严格') && b.textContent.includes('✓'))
    `)
    console.log(`  strict policy selected: ${strictSelected}`)

    const started = await evaluate(`
      (() => {
        const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '开始')
        if (!button) return false
        button.click()
        return true
      })()
    `)
    if (!started) {
      failures.push('new-session sheet had no 开始 button')
    } else if (await waitFor(`/^(?:\\/r\\/[^/]+)?\\/chat\\//.test(location.pathname)`, 'chat screen', 25_000)) {
      console.log(`  session created: ${await evaluate('location.pathname')}`)

      // The pathname changes on navigation, before React has rendered the
      // composer — wait for the element itself, not the route.
      await waitFor(`!!document.querySelector('textarea')`, 'composer', 25_000)

      // This session is Codex (the default provider), so its permission menu
      // must carry three rungs and not 自动判断 — that one is Claude's
      // `permissionMode: 'auto'`, which the app-server has no meaning for.
      // `smoke-claude-browser.mjs` asserts the four-item list on the other side.
      await evaluate(`document.querySelector('[aria-label="权限"]')?.click()`)
      await new Promise((r) => setTimeout(r, 400))
      const permissionMenu = await evaluate(
        `[...document.querySelectorAll('[role="option"]')].map((o) => o.textContent.trim())`,
      )
      if (
        Array.isArray(permissionMenu) &&
        permissionMenu.length === 3 &&
        !permissionMenu.some((t) => t.includes('自动判断'))
      ) {
        console.log(`  Codex permission menu: ${permissionMenu.join(' / ')}`)
      } else {
        failures.push(
          `the Codex permission menu should be three cards and no 自动判断 — got ${JSON.stringify(permissionMenu)}`,
        )
      }
      // Escape, not a click: picking an item would change what the turn below
      // sends with.
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
      await new Promise((r) => setTimeout(r, 300))

      const marker = `BROWSER_${Date.now()}`
      const typed = await evaluate(`
        (() => {
          const el = document.querySelector('textarea')
          if (!el) return false
          // React tracks its own value; bypass it via the native setter or the
          // input event is ignored as a no-op.
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
          setter.call(el, 'Reply with exactly ${marker}. Do not use any tools.')
          el.dispatchEvent(new Event('input', { bubbles: true }))
          return true
        })()
      `)
      if (!typed) {
        failures.push('composer textarea missing')
      } else {
        await new Promise((r) => setTimeout(r, 250))
        await evaluate(`document.querySelector('button[aria-label="发送"]')?.click()`)

        // Text arrives as deltas, so poll for the marker rather than wait for
        // a single settled render.
        const streamed = await waitFor(
          `document.body.innerText.includes(${JSON.stringify(marker)})`,
          `streamed reply containing ${marker}`,
          90_000,
        )
        if (streamed) {
          console.log(`  agent reply streamed into the DOM`)
          // The stream must also settle: `item.completed` replaces the buffer.
          await waitFor(`!document.querySelector('.caret')`, 'streaming to finish', 60_000)
          console.log('  stream settled')
        }
      }
    }
  }

  // ---- 8. the approval round trip, in the UI ----
  //
  // The composer has to be moved to 只读 before anything is typed, or this
  // section waits forever for a sheet that will never appear.
  //
  // What decides whether the agent asks is the rung on the COMPOSER, not the
  // preset chosen in the new-session sheet — the sheet's choice is superseded
  // from the first message on, because `startTurn` recomputes the mode from
  // these two fields on every turn. This step used to rely on having picked
  // 严格 at creation, which does nothing: the session ran at 按需确认, a plain
  // `echo` was auto-approved, and the wait below timed out on a healthy run.
  //
  // Radix's trigger opens on a plain `.click()` and its items select on one
  // too: its pointer-type guard is seeded to "touch", so a synthetic click
  // takes the touch branch rather than the mouse one that needs a real
  // pointerdown.
  await evaluate(`document.querySelector('[aria-label="权限"]')?.click()`)
  await new Promise((r) => setTimeout(r, 400))
  const readOnlyPicked = await evaluate(`
    (() => {
      const option = [...document.querySelectorAll('[role="option"]')]
        .find((o) => o.textContent.trim().startsWith('只读'))
      if (!option) return false
      option.click()
      return true
    })()
  `)
  await new Promise((r) => setTimeout(r, 400))
  const readOnlyShown = await evaluate(
    `(document.querySelector('[aria-label="权限"]')?.textContent ?? '').includes('只读')`,
  )
  console.log(`  composer permission -> 只读: picked=${readOnlyPicked} shown=${readOnlyShown}`)
  if (!readOnlyShown) {
    failures.push('could not put the composer on 只读 — the approval step below needs it')
  }

  // Wait for the composer to be idle first. Waiting on `.caret` disappearing is
  // not the same thing: if the whole reply arrives inside one frame the caret
  // is never observed, that wait passes instantly, and the message below gets
  // typed while the turn is still running — at which point the send button has
  // been swapped for the stop button and the click does nothing.
  const idle = await waitFor(`!!document.querySelector('button[aria-label="发送"]')`, 'composer idle', 90_000)
  if (!idle) {
    const buttons = await evaluate(`
      [...document.querySelectorAll('button')].map(b => b.getAttribute('aria-label') || b.textContent.trim().slice(0, 24)).join(' | ')
    `)
    console.log(`  composer state at failure: ${buttons}`)
  }

  const approvalMarker = `APPROVAL_${Date.now()}`
  const asked = await evaluate(`
    (() => {
      const el = document.querySelector('textarea')
      if (!el) return false
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(el, 'Run this exact shell command and show me its output: echo ${approvalMarker}')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()
  `)

  if (!asked) {
    failures.push('could not drive the composer for the approval test')
  } else {
    await new Promise((r) => setTimeout(r, 400))
    const clickState = await evaluate(`
      (() => {
        const btn = document.querySelector('button[aria-label="发送"]')
        const el = document.querySelector('textarea')
        if (btn) btn.click()
        return {
          sendButton: !!btn,
          disabled: btn ? btn.disabled : null,
          textareaValue: el ? el.value.slice(0, 60) : null,
        }
      })()
    `)
    console.log(`  send click: ${JSON.stringify(clickState)}`)

    // A click that does nothing and a turn that starts but never asks for
    // approval look identical from outside, so check which one happened: the
    // composer clears on a successful send.
    const sendCleared = await waitFor(
      `(document.querySelector('textarea')?.value ?? 'x').length === 0`,
      'composer to clear after send',
      10_000,
    )
    console.log(`  composer cleared after click: ${sendCleared}`)

    const sheetShown = await waitFor(`document.body.innerText.includes('等待你的授权')`, 'approval sheet', 90_000)
    if (sheetShown) {
      const sheetText = await evaluate(
        `document.body.innerText.replace(/\\s+/g,' ').match(/等待你的授权.{0,120}/)?.[0] ?? ''`,
      )
      console.log(`  approval sheet: ${JSON.stringify(sheetText.slice(0, 100))}`)

      const accepted = await evaluate(`
        (() => {
          const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '仅允许这一次')
          if (!btn) return false
          btn.click()
          return true
        })()
      `)
      if (!accepted) {
        failures.push('approval sheet had no 允许 button')
      } else {
        console.log('  tapped 允许')
        // The sheet must disappear on the server's `approval.resolved`, which
        // only arrives if the answer actually reached the agent.
        const dismissed = await waitFor(`!document.body.innerText.includes('等待你的授权')`, 'sheet dismissal', 30_000)
        if (!dismissed) {
          // The sheet reports a failed answer inline; surface it rather than
          // leaving the next reader to guess why nothing happened.
          const sheetError = await evaluate(`
            document.body.innerText.replace(/\\s+/g,' ').match(/等待你的授权.{0,200}/)?.[0] ?? ''
          `)
          console.log(`  sheet still open: ${JSON.stringify(sheetError.slice(0, 160))}`)
        }

        // Assert against the transcript, not the DOM: the prompt we sent
        // contains the marker too, so `innerText.includes(marker)` is satisfied
        // by the user's own message and would pass even if nothing ever ran.
        //
        // Poll, because the sheet dismisses as soon as the approval resolves —
        // which is before the command it approved has actually run.
        //
        // The check is "a command completed successfully in this turn", not
        // "its output contains the marker": codex runs the script through
        // stdin (`powershell.exe -NoProfile -`), so the command line need not
        // mention `echo`, and it has been seen to report exitCode 0 with an
        // empty aggregatedOutput even when the command did produce output.
        const readCommand = `
          fetch((/^\\/r\\/[^/]+/.exec(location.pathname)?.[0] ?? '') + '/api/sessions/' + location.pathname.split('/').pop(), { credentials: 'include' })
            .then(r => r.json())
            .then(t => (t.turns ?? []).flatMap(x => x.items ?? []))
            .then(items => {
              const cmd = items.find(i => i.kind === 'command' && i.exitCode === 0)
              return cmd ? { exitCode: cmd.exitCode, output: (cmd.output ?? '').trim().slice(0, 60) } : null
            })
        `
        let ran = null
        const deadline = Date.now() + 90_000
        while (!ran && Date.now() < deadline) {
          ran = await evaluate(readCommand)
          if (!ran) await new Promise((r) => setTimeout(r, 1_000))
        }
        if (ran) {
          console.log(`  approved command completed: ${JSON.stringify(ran)}`)
        } else {
          failures.push('no command completed in the turn after the approval')
        }
      }
    }
  }
}

export async function runSessionListSearchAndPin(ctx, { base }) {
  const { send, evaluate, waitFor, failures } = ctx

  // ---- 9. the session list: a search that filters, and a pin that reorders ----
  //
  // Both are new interactions on a page whose only other coverage is "it
  // rendered", and both fail silently in the same way: a debounced query that
  // never fires leaves a perfectly normal-looking unfiltered list, and a pin
  // that never reaches the row's sort order simply does nothing. This project
  // has no jsdom, so a component test cannot see either — this is the only
  // place they are observed at all.
  await send('Page.navigate', { url: `${base}/` })
  await waitFor(`document.body.innerText.includes('会话')`, 'sessions screen')
  await waitFor(`document.querySelectorAll('[data-session-id]').length > 1`, 'session rows', 20_000)

  const rowIds = () => evaluate(`[...document.querySelectorAll('[data-session-id]')].map((el) => el.dataset.sessionId)`)
  /** Open the actions sheet of one row, by id. */
  const openMenu = (id) =>
    evaluate(`
      (() => {
        const row = document.querySelector('li[data-session-id=' + ${JSON.stringify(JSON.stringify(id))} + ']')
        const more = row?.querySelector('[aria-label="更多操作"]')
        if (!more) return false
        more.click()
        return true
      })()
    `)

  // A query that matches nothing, because that is the assertion with no room
  // for a false pass: "the list got shorter" can happen by luck, "the list is
  // empty and says so" cannot.
  await evaluate(`document.querySelector('[aria-label="搜索会话"]')?.click()`)
  await waitFor(`!!document.querySelector('[aria-label="搜索会话标题"]')`, 'the search field')
  const searchTyped = await evaluate(`
    (() => {
      const el = document.querySelector('[aria-label="搜索会话标题"]')
      if (!el) return false
      // React tracks its own value; assigning through the prototype setter is
      // what makes the dispatched event look like real typing to it.
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, 'zzzz-no-such-session-zzzz')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()
  `)
  if (searchTyped) {
    // Past the debounce AND the round trip, which is why the wait is on the
    // outcome rather than on a delay.
    const filtered = await waitFor(
      `document.body.innerText.includes('没有匹配')`,
      'the search to empty the list',
      15_000,
    )
    console.log(`  search narrowed the list to nothing: ${filtered}`)
    if (!filtered) {
      const still = await evaluate(`document.querySelectorAll('[data-session-id]').length`)
      failures.push(`the search box did not filter the list (${still} rows still shown)`)
    }
  } else {
    failures.push('could not type into the search field')
  }

  await evaluate(`document.querySelector('[aria-label="关闭搜索"]')?.click()`)
  const restored = await waitFor(
    `document.querySelectorAll('[data-session-id]').length > 1`,
    'the full list to come back after clearing',
    15_000,
  )
  if (!restored) failures.push('clearing the search did not bring the list back')

  // ---- the pin ----
  // The LAST row, not the first: the order is "recently touched", so pinning
  // the top row would produce the same list and prove nothing.
  const before = await rowIds()
  const pinned = before[before.length - 1]
  if (!(await openMenu(pinned))) failures.push('the last row has no actions button')
  await waitFor(`document.body.innerText.includes('置顶（排在最前）')`, 'the actions sheet')
  await evaluate(
    `[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('置顶'))?.click()`,
  )
  const movedUp = await waitFor(
    `document.querySelector('[data-session-id]')?.dataset.sessionId === ${JSON.stringify(pinned)}`,
    'the pinned row to jump to the top',
    15_000,
  )
  console.log(`  pinned ${String(pinned).slice(0, 8)} to the top: ${movedUp}`)
  if (!movedUp) failures.push('pinning a row did not move it to the top of the list')

  // Undone, so a run against the deployed service leaves no trace — the pin
  // lives in `sessionPrefs.ts` and nothing else would ever clear it.
  if (movedUp) {
    await openMenu(pinned)
    await waitFor(`document.body.innerText.includes('取消置顶')`, 'the actions sheet for the pinned row')
    await evaluate(
      `[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('取消置顶'))?.click()`,
    )
    const movedBack = await waitFor(
      `document.querySelector('[data-session-id]')?.dataset.sessionId !== ${JSON.stringify(pinned)}`,
      'unpinning to put the row back',
      15_000,
    )
    console.log(`  unpinned: ${movedBack}`)
    if (!movedBack) failures.push('unpinning did not put the row back where it was')
  }
}
