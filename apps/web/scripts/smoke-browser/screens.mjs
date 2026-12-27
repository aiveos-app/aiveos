export async function runAuthAndTabs(ctx, { base, pin }) {
  const { send, evaluate, waitFor, failures, finish } = ctx

  // ---- 1. anonymous visit shows the login screen ----
  await send('Page.navigate', { url: `${base}/` })
  await waitFor(`!!document.querySelector('input[inputmode], input[type=password], input')`, 'login form')
  const loginText = await evaluate('document.body.innerText.slice(0, 200)')
  console.log(`  login screen: ${JSON.stringify(loginText.replace(/\s+/g, ' ').slice(0, 80))}`)

  // ---- 2. authenticate through the real endpoint ----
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
  console.log('  logged in')

  // ---- 3. the sessions screen renders after a reload ----
  await send('Page.navigate', { url: `${base}/` })
  await waitFor(`document.body.innerText.includes('会话')`, 'sessions screen')
  // The nav bar only renders once the app is past the auth gate.
  await waitFor(`document.body.innerText.includes('设置')`, 'bottom nav')
  const sessionText = await evaluate('document.body.innerText.replace(/\\s+/g, " ").slice(0, 160)')
  console.log(`  sessions screen: ${JSON.stringify(sessionText.slice(0, 90))}`)

  // ---- 4. walk each tab and make sure it renders something ----
  for (const [route, marker] of [
    ['/files', '文件'],
    ['/terminal', 'Ctrl'],
    ['/settings', '工作区'],
  ]) {
    await send('Page.navigate', { url: `${base}${route}` })
    await new Promise((r) => setTimeout(r, 1200))
    const ok = await evaluate(`document.body.innerText.includes(${JSON.stringify(marker)})`)
    if (ok) {
      console.log(`  ${route.padEnd(11)} ok`)
    } else {
      failures.push(`${route} did not render (missing ${JSON.stringify(marker)})`)
      console.log(`  ${route.padEnd(11)} FAILED`)
    }
  }
}

export async function runTerminalPersistence(ctx, { base }) {
  const { send, evaluate, waitFor, failures } = ctx

  // ---- 5. the terminal actually gets a shell, and keeps it ----
  await send('Page.navigate', { url: `${base}/terminal` })
  const gotPrompt = await waitFor(
    `!!document.querySelector('.xterm-rows') && document.querySelector('.xterm-rows').innerText.length > 0`,
    'terminal output',
    20_000,
  )
  if (gotPrompt) {
    const termText = await evaluate(
      `document.querySelector('.xterm-rows').innerText.replace(/\\s+/g,' ').trim().slice(0, 60)`,
    )
    console.log(`  terminal rendered: ${JSON.stringify(termText)}`)
  }

  // The shell belongs to the server, not to this page. Run something, leave the
  // tab the way the bottom nav does, come back — and the screen is still there.
  // This is a full page load, so the only thing that can put the marker back on
  // screen is the server's own mirror; a client-side cache cannot do it.
  const termMarker = `VM_PERSIST_${Date.now()}`
  // xterm only accepts a synthetic input event that looks like real typing:
  // `inputType: 'insertText'` and a `data` payload, or `_inputEvent` drops it.
  const typed = await evaluate(`
    (() => {
      const ta = document.querySelector('.xterm-helper-textarea')
      if (!ta) return false
      ta.focus()
      const text = 'echo ${termMarker}'
      ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
      return true
    })()
  `)
  if (!typed) {
    failures.push('terminal input element missing')
  } else {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', {
        type,
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        ...(type === 'keyDown' ? { text: '\r' } : {}),
      })
    }
  }
  const marked = await waitFor(
    `(document.querySelector('.xterm-rows')?.innerText ?? '').includes(${JSON.stringify(termMarker)})`,
    'the marker to run in the terminal',
    15_000,
  )
  if (marked) console.log(`  terminal ran: ${termMarker}`)

  const terminalStorageKey = `('aiveos.terminalId' + ((/^\\/r\\/([a-zA-Z0-9_-]+)(?:\\/|$)/.exec(location.pathname)?.[1]) ? '.' + /^\\/r\\/([a-zA-Z0-9_-]+)(?:\\/|$)/.exec(location.pathname)[1] : ''))`
  const idBefore = await evaluate(`sessionStorage.getItem(${terminalStorageKey})`)
  await send('Page.navigate', { url: `${base}/` })
  await waitFor(`document.body.innerText.includes('会话')`, 'sessions screen')
  await send('Page.navigate', { url: `${base}/terminal` })

  const returned = await waitFor(
    `(document.querySelector('.xterm-rows')?.innerText ?? '').includes(${JSON.stringify(termMarker)})`,
    'the same shell to come back with its screen',
    20_000,
  )
  const idAfter = await evaluate(`sessionStorage.getItem(${terminalStorageKey})`)
  console.log(`  terminal id: ${idBefore} -> ${idAfter}`)
  if (returned && idBefore && idBefore !== idAfter) {
    failures.push(`the terminal id changed across a tab switch (${idBefore} -> ${idAfter})`)
  }
}

export async function runFileBrowserState(ctx, { base }) {
  const { send, evaluate, waitFor, failures } = ctx

  // ---- 6. the file browser comes back where you left it ----
  // A client-side round trip, not a reload: this is the page's own memory, and
  // a full page load would reset it — so the nav links get clicked.
  const fileState = `(() => {
    const el = document.querySelector('div.scroll-y')
    if (!el) return null
    return {
      top: Math.round(el.scrollTop),
      rows: el.querySelectorAll('ul li').length,
      loading: el.innerText.includes('加载中'),
      head: (document.querySelector('header')?.innerText ?? '').replace(/\\s+/g, ' ').trim(),
    }
  })()`
  // "Back where it was" is the whole assertion, so it is also the wait: there is
  // no fixed delay that is both quick and safe, because the restore runs in a
  // layout effect after the fetch resolves. Comparing all three fields is
  // deliberate — an offset that survives on top of a screen that did not is
  // exactly the bug this step exists for.
  const cameBack = (before) => `(() => {
    const now = ${fileState}
    if (!now || now.loading) return false
    return now.head === ${JSON.stringify(before.head)} &&
      now.rows === ${before.rows} &&
      now.top === ${before.top}
  })()`

  const roundTrip = async (before, label) => {
    await evaluate(`[...document.querySelectorAll('nav a')].find((a) => a.innerText.trim() === '会话').click()`)
    await new Promise((r) => setTimeout(r, 800))
    await evaluate(`[...document.querySelectorAll('nav a')].find((a) => a.innerText.trim() === '文件').click()`)
    await waitFor(cameBack(before), `the ${label} to come back where it was`, 10_000)
    return evaluate(fileState)
  }

  await send('Page.navigate', { url: `${base}/files` })
  await waitFor(`((${fileState})?.rows ?? 0) > 0`, 'file listing')
  // As far as this workspace root allows: a root with fewer rows than fit on
  // screen cannot scroll at all, and then there is no position to keep.
  await evaluate(`(() => {
    const el = document.querySelector('div.scroll-y')
    el.scrollTop = Math.max(el.scrollHeight - el.clientHeight, 0)
  })()`)
  await new Promise((r) => setTimeout(r, 300))
  const listBefore = await evaluate(fileState)
  if (listBefore.top === 0) {
    // Printed rather than silently passed: a workspace root whose listing fits
    // on one screen has no position to lose, and this step proves nothing there.
    console.log('  file position: skipped (this workspace root does not scroll)')
  } else {
    const listAfter = await roundTrip(listBefore, 'file list')
    console.log(`  file list scroll: ${listBefore.top} -> ${listAfter?.top}`)
    if (listAfter?.top !== listBefore.top) {
      failures.push(`the file list lost its position across a tab switch (${listBefore.top} -> ${listAfter?.top})`)
    }
  }

  // And the screen itself, not just the offset: open whatever the first row is
  // (the listing sorts directories first) and leave the tab.
  await evaluate(`(() => {
    const el = document.querySelector('div.scroll-y')
    el.scrollTop = 0
    el.querySelector('ul li button').click()
  })()`)
  const opened = await waitFor(
    `((${fileState})?.loading === false) && ((${fileState})?.head ?? '') !== ${JSON.stringify(listBefore.head)}`,
    'a file or directory to open',
  )
  if (opened) {
    const viewBefore = await evaluate(fileState)
    const viewAfter = await roundTrip(viewBefore, 'opened file')
    console.log(`  open view: ${JSON.stringify(viewBefore.head.slice(0, 40))}`)
    if (viewAfter?.head !== viewBefore.head) {
      failures.push(
        `the file browser came back to a different screen (${JSON.stringify(viewBefore.head)} -> ${JSON.stringify(viewAfter?.head)})`,
      )
    }
  }
}
