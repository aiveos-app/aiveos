import assert from 'node:assert/strict'
import { cwd, runners, summary, threadId } from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'

export async function setupAdaptedRoutes(context) {
  const sessionRoots = { local: `${cwd}/worktree-a`, build: `${cwd}/worktree-b` }
  const folders = { local: 'scratch', build: 'scratch' }
  const projectNames = { local: [], build: [] }
  const createdEntries = { local: new Map(), build: new Map() }
  const createRequests = []
  const moveRequests = []
  const sourceRefresh = Promise.withResolvers()
  const uploads = new Map()
  const uploadRequests = []
  let lostUploadAck = false
  const task = (id, output) => ({
    id,
    kind: 'tool',
    name: 'manage_task',
    title: 'status',
    status: 'done',
    input: { Action: 'status', TaskId: 'synthetic/task-79' },
    output,
  })
  const tasks = [
    task('status-1'),
    {
      id: 'update-plan',
      kind: 'tool',
      name: 'update_steps',
      title: '更新计划',
      status: 'done',
      input: {
        steps: [
          { title: 'First step', status: 'done' },
          { title: 'Second step', status: 'in_progress' },
        ],
      },
    },
    { id: 'task-command', kind: 'command', command: 'npm test', status: 'done', exitCode: 0, output: '' },
    task('status-2'),
    {
      ...task('status-3', 'Task: synthetic/task-80\nStatus: DONE\nLog: /fixture/log.txt'),
      input: { Action: 'status', TaskId: 'synthetic/task-80' },
    },
  ]

  await context.route(/\/(?:r\/[^/]+\/)?api\//, async (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    const match = /^\/r\/(local|build)(\/api\/.*)$/.exec(pathname)
    if (!match) return routeHttp(route)
    const [, runner, endpoint] = match
    const session = { ...summary(runners.find((value) => value.id === runner)), cwd: sessionRoots[runner] }
    if (endpoint === '/api/projects') {
      if (route.request().method() === 'PATCH') {
        const renamed = route.request().postDataJSON()
        assert.equal(renamed.path, sessionRoots[runner])
        projectNames[runner] = [renamed]
        return route.fulfill({ json: renamed })
      }
      return route.fulfill({
        json: {
          data: [{ id: 'root', name: '项目', path: cwd, isGitRepo: true }],
          names: projectNames[runner],
        },
      })
    }
    if (endpoint === '/api/sessions') return route.fulfill({ json: { data: [session] } })
    if (endpoint === `/api/sessions/${threadId}/open`) return route.fulfill({ json: session })
    if (endpoint === `/api/sessions/${threadId}`)
      return route.fulfill({ json: { session, turns: [{ id: 'adapted', status: 'completed', items: tasks }] } })
    const prefix = '/api/files/uploads'
    if (endpoint === `${prefix}/capabilities`) {
      return route.fulfill({ json: { chunkBytes: 1024 * 1024, webRtc: false } })
    }
    if (endpoint === `${prefix}/check`) {
      const { entries } = route.request().postDataJSON()
      return route.fulfill({
        json: {
          conflicts: entries
            .filter((entry) => entry.relativePath === '同名.txt')
            .map((entry) => ({
              relativePath: entry.relativePath,
              reason: 'exists',
              canReplace: true,
            })),
        },
      })
    }
    if (endpoint === prefix) {
      const request = route.request().postDataJSON()
      uploadRequests.push({ runner, ...request })
      const key = `${runner}:${request.id}`
      let upload = uploads.get(key)
      if (!upload) {
        upload = { ...request, offset: 0, state: 'pending' }
        uploads.set(key, upload)
      }
      return route.fulfill({ json: { state: upload.state, offset: upload.offset, entry: upload.entry } })
    }
    if (endpoint.startsWith(`${prefix}/`)) {
      const [, id, action] = endpoint.slice(prefix.length).split('/')
      const upload = uploads.get(`${runner}:${id}`)
      if (!upload) return route.fulfill({ status: 404, json: { error: 'upload_not_found' } })
      if (action === 'chunk') {
        assert.equal(Number(searchParams.get('offset')), upload.offset)
        upload.offset += route.request().postDataBuffer().length
        if (upload.relativePath === '拖放.txt' && !lostUploadAck) {
          lostUploadAck = true
          return route.abort('failed')
        }
      } else if (action === 'complete') {
        assert.equal(upload.offset, upload.size)
        assert.equal(route.request().postDataJSON().policy, upload.relativePath === '同名.txt' ? 'keepBoth' : 'ask')
        const name = upload.relativePath === '同名.txt' ? '同名 (1).txt' : upload.relativePath
        upload.entry = { path: `${upload.directory}/${name}`, name, type: 'file', size: upload.size }
        upload.state = 'complete'
        const entries = createdEntries[runner].get(upload.directory) ?? []
        createdEntries[runner].set(upload.directory, [...entries, upload.entry])
      }
      return route.fulfill({ json: { state: upload.state, offset: upload.offset, entry: upload.entry } })
    }
    if (endpoint === '/api/files') {
      const method = route.request().method()
      if (method === 'POST') {
        const { path, name, type } = route.request().postDataJSON()
        createRequests.push({ runner, path, name, type })
        const entries = createdEntries[runner].get(path) ?? []
        if ((path === sessionRoots[runner] && name === folders[runner]) || entries.some((entry) => entry.name === name))
          return route.fulfill({ status: 409, json: { error: 'file name already exists' } })
        const entry = { name, path: `${path}/${name}`, type, ...(type === 'file' ? { size: 0 } : {}) }
        createdEntries[runner].set(path, [...entries, entry])
        return route.fulfill({ status: 201, json: entry })
      }
      if (method === 'PATCH' || method === 'DELETE') {
        const body = route.request().postDataJSON()
        if (method === 'PATCH' && body.directory) {
          moveRequests.push({ runner, ...body })
          const parent = body.path.slice(0, body.path.lastIndexOf('/'))
          const from = createdEntries[runner].get(parent) ?? []
          const into = createdEntries[runner].get(body.directory) ?? []
          const source = from.find((entry) => entry.path === body.path)
          assert.ok(source)
          const replacement = { ...source, path: `${body.directory}/${source.name}` }
          createdEntries[runner].set(
            parent,
            from.filter((entry) => entry !== source),
          )
          createdEntries[runner].set(body.directory, [...into, replacement])
          return route.fulfill({ json: replacement })
        }
        assert.equal(body.type, 'directory')
        assert.equal(body.path, `${sessionRoots[runner]}/${folders[runner]}`)
        if (method === 'PATCH') {
          folders[runner] = body.name
          return route.fulfill({
            json: { type: 'directory', path: `${sessionRoots[runner]}/${body.name}`, name: body.name },
          })
        }
        assert.equal(body.confirmed, true)
        folders[runner] = null
        return route.fulfill({ json: { ok: true } })
      }
      const path = searchParams.get('path')
      if (moveRequests.length === 1 && path === `${sessionRoots.build}/scripts`) await sourceRefresh.promise
      const added = createdEntries[runner].get(path) ?? []
      if (path === cwd) {
        return route.fulfill({
          json: {
            data: [
              { name: 'worktree-a', path: sessionRoots.local, type: 'directory' },
              { name: 'worktree-b', path: sessionRoots.build, type: 'directory' },
              ...added,
            ],
          },
        })
      }
      if (path === sessionRoots[runner]) {
        return route.fulfill({
          json: {
            data: [
              ...(folders[runner]
                ? [{ name: folders[runner], path: `${path}/${folders[runner]}`, type: 'directory' }]
                : []),
              ...added,
            ],
          },
        })
      }
      if (path === `${sessionRoots[runner]}/${folders[runner]}`) {
        return route.fulfill({
          json: { data: [{ name: 'child.txt', path: `${path}/child.txt`, type: 'file' }, ...added] },
        })
      }
      return route.fulfill({ json: { data: added } })
    }
    if (endpoint === '/api/files/content')
      return route.fulfill({
        json: { path: searchParams.get('path'), text: 'fixture', bytes: 7, truncated: false, rev: '1' },
      })
    if (endpoint === '/api/files/diff') return route.fulfill({ json: { diff: '' } })
    if (endpoint === '/api/git/status') {
      const repoRoot = searchParams.get('root')
      return route.fulfill({
        json: {
          isRepo: true,
          repoRoot,
          branch: 'main',
          stagedRevision: 'fixture-index-one',
          upstream: 'origin/main',
          ahead: 0,
          behind: 1,
          files: [
            {
              path: 'same.txt',
              fullPath: `${repoRoot}/same.txt`,
              index: 'M',
              working: 'M',
              staged: true,
              unstaged: true,
              untracked: false,
            },
          ],
        },
      })
    }
    if (endpoint === '/api/git/diff') {
      const staged = searchParams.get('staged')
      const added = staged === 'true' ? 'ready' : staged === 'false' ? 'draft' : 'all'
      return route.fulfill({
        json: {
          diff: `diff --git a/same.txt b/same.txt\n--- a/same.txt\n+++ b/same.txt\n@@ -1 +1 @@\n-old\n+${added}\n`,
        },
      })
    }
    if (endpoint === '/api/git/fetch') {
      return route.fulfill({ json: { ok: true, output: '获取远端更新成功' } })
    }
    if (endpoint === '/api/git/pull') {
      return route.fulfill({ json: { ok: true, output: '拉取成功' } })
    }
    if (endpoint === '/api/git/log') {
      const repoRoot = searchParams.get('root')
      return route.fulfill({
        json: {
          isRepo: true,
          repoRoot,
          hasMore: false,
          commits: [
            {
              hash: 'a1b2c3d4e5f60001',
              shortHash: 'a1b2c3d',
              parents: ['9988776655443322'],
              subject: 'feat: initial commit history check',
              author: 'dev',
              committedAt: Date.now() - 300_000,
              refs: [
                { name: 'main', kind: 'head' },
                { name: 'origin/main', kind: 'remote' },
              ],
            },
          ],
        },
      })
    }
    if (endpoint === '/api/git/commit-diff') {
      const repoRoot = searchParams.get('root')
      return route.fulfill({
        json: {
          repoRoot,
          hash: searchParams.get('hash') || 'a1b2c3d4e5f60001',
          subject: 'feat: initial commit history check',
          author: 'dev',
          committedAt: Date.now() - 300_000,
          files: [{ path: 'same.txt', status: 'M' }],
          diff: 'diff --git a/same.txt b/same.txt\n--- a/same.txt\n+++ b/same.txt\n@@ -1 +1 @@\n-prev\n+history-change\n',
        },
      })
    }
    if (endpoint === '/api/preview/ports')
      return route.fulfill({ json: { data: [{ port: 5173, address: '127.0.0.1' }] } })
    return routeHttp(route)
  })
  await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)

  return {
    sessionRoots,
    projectNames,
    createRequests,
    moveRequests,
    sourceRefresh,
    uploadRequests,
    getLostUploadAck: () => lostUploadAck,
  }
}
