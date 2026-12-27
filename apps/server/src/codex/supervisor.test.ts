import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFile, spawn } from 'node:child_process'
import { AppServerSupervisor } from './supervisor.js'
import type { AppServerRequest } from './AppServerClient.js'

vi.mock('node:child_process', () => ({ spawn: vi.fn(), execFile: vi.fn() }))
vi.mock('../agents/runtime.js', () => ({ resolveCodexBin: () => ({ cmd: 'test-codex', args: [] }) }))
vi.mock('../agents/codexNativeProvider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/codexNativeProvider.js')>()),
  codexNativeModelProvider: () => 'openai',
}))

class FakeChild extends EventEmitter {
  pid = 12345
  exitCode: number | null = null
  signalCode: string | null = null
  stdout = null
  stderr = null
  kill = vi.fn(() => {
    this.exitCode = 0
    this.emit('exit', 0, null)
    return true
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('Codex supervisor shutdown', () => {
  it('kills the Windows launcher tree asynchronously and cancels the old shutdown timer before restart', async () => {
    vi.useFakeTimers()
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
    const old = new FakeChild()
    const next = new FakeChild()
    vi.mocked(spawn)
      .mockReturnValueOnce(old as unknown as ReturnType<typeof spawn>)
      .mockReturnValueOnce(next as unknown as ReturnType<typeof spawn>)
    vi.mocked(execFile).mockImplementation(((_file: unknown, _args: unknown, _opts: unknown, cb?: unknown) => {
      old.exitCode = 0
      old.emit('exit', 0, null)
      if (typeof cb === 'function') cb(null, '', '')
      return {} as ReturnType<typeof execFile>
    }) as typeof execFile)
    const supervisor = new AppServerSupervisor()
    await supervisor.start()
    await supervisor.restart()
    expect(execFile).toHaveBeenCalledWith(
      'taskkill',
      ['/PID', '12345', '/T', '/F'],
      expect.objectContaining({ windowsHide: true }),
      expect.any(Function),
    )
    await vi.advanceTimersByTimeAsync(6000)
    expect(old.kill).not.toHaveBeenCalled()
    expect(next.kill).not.toHaveBeenCalled()
    vi.mocked(execFile).mockImplementation(((_file: unknown, _args: unknown, _opts: unknown, cb?: unknown) => {
      next.exitCode = 0
      next.emit('exit', 0, null)
      if (typeof cb === 'function') cb(null, '', '')
      return {} as ReturnType<typeof execFile>
    }) as typeof execFile)
    await supervisor.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not touch an externally managed app-server', async () => {
    const supervisor = new AppServerSupervisor({ attachUrl: 'ws://127.0.0.1:9999' })
    await supervisor.start()
    await supervisor.restart()
    await supervisor.stop()
    expect(spawn).not.toHaveBeenCalled()
    expect(execFile).not.toHaveBeenCalled()
  })

  it('initializes only an ephemeral credential store and reauthenticates after respawning', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
    vi.mocked(spawn)
      .mockReturnValueOnce(new FakeChild() as unknown as ReturnType<typeof spawn>)
      .mockReturnValueOnce(new FakeChild() as unknown as ReturnType<typeof spawn>)
    const supervisor = new AppServerSupervisor({
      connection: () => ({
        id: 'profile-test',
        name: 'Gateway',
        baseUrl: 'https://example.test/v1',
        apiKey: 'test-token',
        model: 'model',
        models: [],
        updatedAt: 1,
      }),
    })
    const request = vi.fn().mockResolvedValue({ config: { cli_auth_credentials_store: 'file' } })
    await supervisor.start()
    expect(supervisor.modelProvider).toBe('openai')
    await expect(supervisor.configureClient(request as AppServerRequest)).rejects.toThrow('ephemeral')
    expect(request).toHaveBeenCalledTimes(1)
    request.mockResolvedValue({ config: { cli_auth_credentials_store: 'ephemeral' } })
    await supervisor.configureClient(request as AppServerRequest)
    expect(request).toHaveBeenCalledWith('account/login/start', { type: 'apiKey', apiKey: 'test-token' })
    await supervisor.configureClient(request as AppServerRequest)
    expect(request).toHaveBeenCalledTimes(3)
    await supervisor.restart()
    await supervisor.configureClient(request as AppServerRequest)
    expect(request).toHaveBeenCalledTimes(5)
    await supervisor.stop()
  })
})
