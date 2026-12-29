import assert from 'node:assert/strict'
import {
  creations,
  cwd,
  emptyProjectCwd,
  faults,
  fileContents,
  filePath,
  fileSaves,
  imageBytes,
  imagePath,
  item,
  newThreadId,
  pins,
  runnerNames,
  runners,
  searches,
  sendEvent,
  sent,
  singleRunnerName,
  sockets,
  summary,
  terminalEvents,
  terminalInputs,
  threadId,
  titles,
  turns,
} from './fixtures.mjs'

export async function routeHttp(route, mode = 'multi', settings) {
  const { pathname, searchParams } = new URL(route.request().url())
  if (settings) settings.requests.push(`${route.request().method()} ${pathname}`)
  if (pathname === '/api/hub') {
    return mode === 'standalone'
      ? route.fulfill({ status: 404, json: { error: 'not_found' } })
      : route.fulfill({ json: { mode: 'hub' } })
  }
  if (pathname === '/api/auth/mode') return route.fulfill({ json: { authDisabled: mode === 'multi' } })
  if (pathname === '/api/auth/me') return route.fulfill({ json: { authenticated: true } })
  if (pathname === '/api/auth/sessions') return route.fulfill({ json: { data: [] } })
  if (pathname === '/api/auth/logout-all' && settings) return route.fulfill({ json: { ok: true } })
  if (pathname === '/api/push/config') {
    return route.fulfill({
      json: {
        supported: true,
        publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
        subscriptionCount: settings?.pushSubs?.size ?? 0,
      },
    })
  }
  if (pathname === '/api/push/subscribe') {
    if (settings) settings.pushSubs ??= new Set()
    const body = route.request().postDataJSON() ?? {}
    if (route.request().method() === 'POST' && body.endpoint) settings?.pushSubs?.add(body.endpoint)
    if (route.request().method() === 'DELETE' && body.endpoint) settings?.pushSubs?.delete(body.endpoint)
    return route.fulfill({ json: { ok: true, count: settings?.pushSubs?.size ?? 0 } })
  }
  if (pathname === '/api/push/test') {
    const count = settings?.pushSubs?.size ?? 0
    return route.fulfill({ json: { ok: true, sent: count, failed: 0, removed: 0 } })
  }
  if (pathname === '/api/push/prefs') {
    return route.fulfill({ json: { ok: true, updated: true } })
  }
  if (pathname === '/api/runners') {
    if (settings && route.request().method() === 'POST') {
      const { name } = route.request().postDataJSON()
      settings.addedRunner = { id: 'install-fixture', name, online: false, managed: true, lastSeen: null }
      return route.fulfill({ status: 201, json: { ...settings.addedRunner, token: 'x'.repeat(48) } })
    }
    if (mode === 'single') {
      return route.fulfill({ json: { default: 'local', data: [{ ...runners[0], name: singleRunnerName }] } })
    }
    const data = (settings?.removedBuild ? runners.slice(0, 1) : runners).map((runner) => ({
      ...runner,
      name: runnerNames.get(runner.id) ?? runner.name,
    }))
    return route.fulfill({
      json: { default: 'local', data: settings?.addedRunner ? [...data, settings.addedRunner] : data },
    })
  }
  const runnerToRename = /^\/api\/runners\/(local|build)$/.exec(pathname)?.[1]
  if (runnerToRename && route.request().method() === 'PATCH') {
    const { name } = route.request().postDataJSON()
    if (name === '保存失败') return route.fulfill({ status: 500, json: { error: 'runner_store_unwritable' } })
    runnerNames.set(runnerToRename, name)
    return route.fulfill({ json: { id: runnerToRename, name } })
  }
  if (pathname === '/api/runners/build' && settings && route.request().method() === 'DELETE') {
    settings.removedBuild = true
    return route.fulfill({ json: { ok: true } })
  }
  if (pathname === '/api/system/update') {
    return route.fulfill({ json: { scope: mode === 'standalone' ? 'standalone' : 'hub', supported: false } })
  }
  if (pathname === '/api/memos/index') {
    return route.fulfill({ json: { byTargetKey: {}, total: 0, open: 0 } })
  }
  if (pathname === '/api/memos/cascade') {
    return route.fulfill({ json: { session: [], project: [], runner: [] } })
  }
  if (pathname === '/api/memos') {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() ?? {}
      const now = Date.now()
      return route.fulfill({
        status: 201,
        json: {
          memo: {
            id: 'memo_smoke_1',
            target: body.target ?? { type: 'global' },
            targetKey: 'global',
            targetSnapshot: body.targetSnapshot,
            title: body.title,
            content: body.content ?? '',
            tags: [],
            pinned: Boolean(body.pinned),
            done: Boolean(body.done),
            createdAt: now,
            updatedAt: now,
          },
        },
      })
    }
    return route.fulfill({ json: { data: [], total: 0 } })
  }
  if (/^\/api\/memos\/[^/]+$/.test(pathname)) {
    if (route.request().method() === 'DELETE') return route.fulfill({ json: { ok: true } })
    const now = Date.now()
    const body = route.request().method() === 'PATCH' ? (route.request().postDataJSON() ?? {}) : {}
    return route.fulfill({
      json: {
        memo: {
          id: pathname.split('/').pop(),
          target: body.target ?? { type: 'global' },
          targetKey: 'global',
          title: body.title ?? undefined,
          content: body.content ?? '',
          tags: [],
          pinned: Boolean(body.pinned),
          done: Boolean(body.done),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  }

  const [, id, endpoint] =
    mode === 'standalone' ? ['', 'local', pathname] : (/^\/r\/([^/]+)(\/api\/.*)$/.exec(pathname) ?? [])
  const runner = runners.find((entry) => entry.id === id)
  if (!runner) {
    faults.push(`Unexpected HTTP ${route.request().method()} ${pathname}`)
    return route.fulfill({ status: 404, json: { error: 'not_found' } })
  }
  if (!runner.online) return route.fulfill({ status: 503, json: { error: 'runner_offline' } })
  if (endpoint === '/api/system/update') return route.fulfill({ json: { scope: 'runner', supported: false } })
  if (endpoint === '/api/agents') return route.fulfill({ json: { data: [] } })
  if (endpoint === '/api/health' && (settings || mode === 'single')) {
    const status = id === 'build' && settings ? settings.buildHealth : 200
    if (status !== 200) {
      return route.fulfill({ status, json: { error: status === 503 ? 'runner_offline' : 'fixture_health_failed' } })
    }
    return route.fulfill({
      json: {
        ok: true,
        uptime: 60,
        build: { version: `fixture-${id}`, commit: null, dirty: false, builtAt: null },
        buildOnDisk: null,
        providers: [],
        roots: [cwd],
        terminal: { enabled: true },
      },
    })
  }
  if (endpoint === '/api/projects') {
    const data = [{ id: 'same-id', name: '项目', path: cwd, isGitRepo: true }]
    if (id === 'build') data.push({ id: 'empty-project', name: '空项目', path: emptyProjectCwd, isGitRepo: false })
    return route.fulfill({ json: { data } })
  }
  if (endpoint === '/api/sessions') {
    if (route.request().method() === 'POST') {
      const options = route.request().postDataJSON()
      const session = { ...summary(runner), id: newThreadId, title: `新会话 · ${runner.name}`, cwd: options.cwd }
      creations.set(id, { options, session })
      return route.fulfill({ status: 201, json: session })
    }
    const search = searchParams.get('search') ?? ''
    if (search) searches.push({ runner: id, search })
    const sessions = [mode === 'single' ? { ...summary(runner), cwd: 'D:\\workspaces\\same-path\\' } : summary(runner)]
    const created = creations.get(id)
    if (created) sessions.push(created.session)
    return route.fulfill({ json: { data: sessions.filter(({ title }) => title.includes(search)) } })
  }
  if (endpoint === `/api/sessions/${threadId}/open`) return route.fulfill({ json: summary(runner) })
  if (endpoint === `/api/sessions/${threadId}`) {
    if (route.request().method() === 'PATCH') {
      const { name, pinned } = route.request().postDataJSON()
      if (name === '保存会话失败') return route.fulfill({ status: 500, json: { error: '无法保存会话名称' } })
      if (typeof name === 'string') titles.set(id, name)
      else {
        assert.equal(typeof pinned, 'boolean')
        pins.set(id, pinned)
      }
      return route.fulfill({ json: { ok: true } })
    }
    return route.fulfill({ json: { session: summary(runner), turns: turns.get(id) } })
  }
  const created = creations.get(id)
  if (created && endpoint === `/api/sessions/${newThreadId}/open`) return route.fulfill({ json: created.session })
  if (created && endpoint === `/api/sessions/${newThreadId}`)
    return route.fulfill({ json: { session: created.session, turns: [] } })
  if (endpoint === '/api/providers/antigravity/quota')
    return route.fulfill({
      json: {
        data: {
          updatedAt: Date.now(),
          windows: [
            { group: 'Gemini', models: ['Gemini Mock'], label: '每周', remaining: 82 },
            { group: 'Other', models: ['Gemini Second'], label: '每周', remaining: 19 },
          ],
        },
      },
    })
  if (endpoint === '/api/providers/claude/quota') return route.fulfill({ json: { data: null } })
  if (endpoint === '/api/providers/codex/quota')
    return route.fulfill({
      json: {
        data: {
          updatedAt: Date.now(),
          windows: [
            { minutes: 300, remaining: 87 },
            { minutes: 10080, remaining: route.request().url().includes('refresh=1') ? 17 : 28 },
          ],
        },
      },
    })
  if (endpoint === '/api/providers/codex/models')
    return route.fulfill({ json: { data: [{ id: 'codex-mock', displayName: 'Codex mock', efforts: [] }] } })
  if (mode === 'single' && endpoint === '/api/agent-profiles')
    return route.fulfill({ json: { data: { opencode: [] }, active: { opencode: null } } })
  if (mode === 'single' && endpoint === '/api/providers')
    return route.fulfill({
      json: { default: 'opencode', data: [{ id: 'opencode', displayName: 'OpenCode', available: false }] },
    })
  if (endpoint === '/api/providers')
    return route.fulfill({ json: { default: 'codex', data: [{ id: 'codex', name: 'Codex', available: true }] } })
  if (/^\/api\/sessions\/[^/]+\/background-terminals$/.test(endpoint)) {
    return route.fulfill({
      json: {
        supported: true,
        data: settings?.bgTerminals ? [...settings.bgTerminals] : [],
      },
    })
  }
  const termKillMatch = /^\/api\/sessions\/[^/]+\/background-terminals\/([^/]+)\/terminate$/.exec(endpoint)
  if (termKillMatch && route.request().method() === 'POST') {
    const pid = decodeURIComponent(termKillMatch[1])
    if (settings?.bgTerminals) {
      settings.bgTerminals = settings.bgTerminals.filter((t) => t.processId !== pid)
      settings.killedTerminals ??= []
      settings.killedTerminals.push(pid)
    }
    return route.fulfill({ json: { terminated: true } })
  }
  if (endpoint === '/api/files/locations') return route.fulfill({ json: { data: [] } })
  if (endpoint === '/api/files') {
    if (id === 'build' && searchParams.get('path') === emptyProjectCwd) {
      return route.fulfill({ json: { data: [] } })
    }
    assert.equal(searchParams.get('path'), cwd)
    return route.fulfill({
      json: {
        data: [
          { name: 'same.txt', path: filePath, type: 'file' },
          { name: 'same.png', path: imagePath, type: 'file' },
          ...(searchParams.get('hidden') === 'true'
            ? [
                { name: '.gitignore', path: `${cwd}/.gitignore`, type: 'file' },
                { name: '.github', path: `${cwd}/.github`, type: 'directory' },
              ]
            : []),
        ],
      },
    })
  }
  if (endpoint === '/api/files/image') {
    assert.equal(searchParams.get('path'), imagePath)
    return route.fulfill({ contentType: 'image/png', body: imageBytes })
  }
  if (endpoint === '/api/files/diff') {
    assert.equal(searchParams.get('path'), filePath)
    const diff = [
      'diff --git a/same.txt b/same.txt',
      '--- a/same.txt',
      '+++ b/same.txt',
      '@@ -1 +1 @@',
      '-原文件内容',
      `+${runner.name} 的文件改动`,
    ].join('\n')
    return route.fulfill({ json: { diff } })
  }
  if (endpoint === '/api/files/content') {
    if (route.request().method() === 'PUT') {
      const { path, text } = route.request().postDataJSON()
      assert.equal(path, filePath)
      fileSaves.push({ runner: id, text })
      fileContents.set(id, text)
    } else {
      assert.equal(searchParams.get('path'), filePath)
    }
    const text = fileContents.get(id)
    return route.fulfill({ json: { path: filePath, text, truncated: false, bytes: Buffer.byteLength(text), rev: id } })
  }
  if (endpoint === '/api/features')
    return route.fulfill({ json: { terminal: true, terminalReason: null, terminalShells: ['bash'] } })

  faults.push(`Unexpected HTTP ${route.request().method()} ${pathname}`)
  return route.fulfill({ status: 404, json: { error: 'not_found' } })
}

export function routeSocket(route) {
  const { pathname, searchParams } = new URL(route.url())
  const parts = pathname.split('/')
  const runner = runners.find(({ id }) => id === (parts[2] || 'local'))
  if (!runner) throw new Error(`Unexpected socket: ${route.url()}`)
  if (!runner.online) {
    route.close({ code: 1013, reason: 'runner unavailable' })
    return
  }
  if (parts[4] === 'terminal') {
    const launchCwd = searchParams.get('cwd')
    const attachment = searchParams.get('id')
    const connection = { runner: runner.id, cwd: launchCwd, attachment }
    terminalEvents.emit('connection', connection)
    route.onMessage((raw) => {
      const frame = JSON.parse(raw)
      if (frame.type !== 'input') return
      const input = { runner: runner.id, data: frame.data }
      terminalInputs.push(input)
      terminalEvents.emit('input', input)
    })
    route.send(
      JSON.stringify({
        type: 'ready',
        id: `terminal-${runner.id}`,
        shell: 'bash',
        cwd: launchCwd,
        attached: Boolean(attachment),
      }),
    )
    route.send(JSON.stringify({ type: 'snapshot', data: 'copytoken\r\n' }))
    return
  }
  sockets.set(runner.id, route)
  route.send(JSON.stringify({ type: 'hello', subscribed: [], pendingApprovalIds: [] }))

  route.onMessage((raw) => {
    const message = JSON.parse(raw)
    if (message.type === 'ping') {
      route.send(JSON.stringify({ type: 'pong' }))
      return
    }
    if (message.type === 'subscribe' || message.type === 'unsubscribe') return
    sent.push({ runner: runner.id, message })
    route.send(JSON.stringify({ type: 'ack', requestId: message.clientRequestId, ok: true }))
    if (message.type === 'answerApproval') {
      sendEvent(route, { kind: 'approval.resolved', threadId, requestId: message.requestId })
      return
    }
    assert.equal(message.type, 'startTurn')
    const list = turns.get(runner.id)
    const turnId = `turn-${list.length}`
    const prompt = message.input.find(({ type }) => type === 'text').text
    const items = [
      item(`${turnId}-user`, 'user', prompt),
      item(
        `${turnId}-reply`,
        'assistant',
        prompt.startsWith('请仅根据以下已暂存差异') ? 'fix: 核对会话提交范围' : `${runner.name} 回复 ${prompt}`,
      ),
    ]
    list.push({ id: turnId, items, status: 'completed' })
    sendEvent(route, { kind: 'turn.started', threadId, turnId })
    for (const value of items) sendEvent(route, { kind: 'item.completed', threadId, turnId, item: value })
    sendEvent(route, { kind: 'turn.completed', threadId, turnId, status: 'completed' })
  })
}
