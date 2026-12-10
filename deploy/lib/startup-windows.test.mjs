import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerWindowsStartup } from './startup-windows.mjs'

const target = 'C:\\Users\\Alice\\AiveOS Runner & tools'
const node = 'C:\\Program Files\\nodejs\\node.exe'

test('Windows registration uses absolute paths and a stable task ID per installation', async () => {
  const calls = []
  const spawn = (exe, argv, options) => {
    calls.push({ exe, argv, options })
    return { status: 0, stdout: '{"mode":"boot"}' }
  }
  assert.deepEqual(await registerWindowsStartup({ target, name: 'runner', node, spawn }), { mode: 'boot' })
  assert.deepEqual(
    await registerWindowsStartup({ target: target.toUpperCase(), name: 'runner-upgraded', node, spawn }),
    { mode: 'boot' },
  )
  assert.match(calls[0].exe, /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i)
  assert.match(calls[0].argv.at(-1), /-AtStartup/)
  assert.match(calls[0].argv.at(-1), /-AtLogOn -User \$sid/)
  assert.match(calls[0].argv.at(-1), /RestartCount = 5/)
  assert.match(calls[0].argv.at(-1), /RestartInterval = \(New-TimeSpan -Minutes 1\)/)
  assert.equal(calls[0].argv.at(-1).includes(target), false)
  assert.equal(calls[0].options.windowsHide, true)
  assert.equal(calls[0].options.env.AIVEOS_STARTUP_TARGET, target)
  assert.equal(calls[0].options.env.AIVEOS_STARTUP_NODE, node)
  assert.equal(calls[0].options.env.AIVEOS_STARTUP_TASK, calls[1].options.env.AIVEOS_STARTUP_TASK)
})

test('Windows registration reports sign-in fallback and scheduler failure accurately', async () => {
  const register = (spawn) => registerWindowsStartup({ target, name: 'runner', node, spawn })
  assert.deepEqual(await register(() => ({ status: 0, stdout: '{"mode":"login","detail":"Access denied"}' })), {
    mode: 'login',
    detail: 'Access denied',
  })
  assert.deepEqual(await register(() => ({ status: 1, stderr: 'Task Scheduler unavailable' })), {
    mode: 'unavailable',
    detail: 'Task Scheduler unavailable',
  })
  assert.equal((await register(() => ({ status: 0, stdout: '{}' }))).mode, 'unavailable')
})
