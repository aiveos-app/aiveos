import { spawn, type ChildProcess } from 'node:child_process'
import { statSync } from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { Config } from '../config.js'

export function memoryPackOptions(stateDir: string, env = process.env) {
  const binary = env.AIVEOS_MEMORY_BIN?.trim()
  if (!binary) return
  const token = env.AIVEOS_MEMORY_TOKEN
  const config = env.AIVEOS_MEMORY_CONFIG?.trim()
  const dataDir = env.AIVEOS_MEMORY_DATA_DIR?.trim() || path.join(stateDir, 'memory-runtime')
  const url = new URL(env.AIVEOS_MEMORY_URL || 'http://127.0.0.1:24810')
  if (
    !path.isAbsolute(binary) ||
    !statSync(binary).isFile() ||
    !token ||
    token.length < 32 ||
    (config && (!path.isAbsolute(config) || !statSync(config).isFile())) ||
    !path.isAbsolute(dataDir) ||
    url.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
    !url.port ||
    url.pathname !== '/' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('memory_pack_configuration_invalid')
  return { binary, token, config, dataDir, listen: url.host }
}

export function startMemoryPack(app: FastifyInstance, config: Config) {
  let options: ReturnType<typeof memoryPackOptions>
  try {
    options = memoryPackOptions(config.stateDir)
  } catch {
    app.log.warn('memory_pack_configuration_invalid')
    return
  }
  if (!options) return
  const { binary, token, config: configPath, dataDir, listen } = options
  let child: ChildProcess | undefined
  let restart: NodeJS.Timeout | undefined
  let closing = false
  let failures = 0

  function start() {
    const started = Date.now()
    const env = { ...process.env, AIVEMEM_ADMIN_TOKEN: token, AIVEMEM_DATA_DIR: dataDir, AIVEMEM_LISTEN: listen }
    delete (env as NodeJS.ProcessEnv).AIVEOS_MEMORY_TOKEN
    delete (env as NodeJS.ProcessEnv).AIVEOS_MEMORY_MCP_TOKENS
    child = spawn(binary, ['serve', ...(configPath ? ['--config', configPath] : [])], {
      env,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.on('error', () => app.log.warn('memory_pack_start_failed'))
    child.on('close', (code) => {
      child = undefined
      if (closing) return
      app.log.warn({ code }, 'memory_pack_exited')
      failures = Date.now() - started >= 60_000 ? 0 : Math.min(failures + 1, 6)
      restart = setTimeout(start, Math.min(60_000, 1000 * 2 ** failures)).unref()
    })
  }

  app.addHook('onReady', async () => start())
  app.addHook('onClose', async () => {
    closing = true
    clearTimeout(restart)
    const process = child
    if (!process) return
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        process.kill('SIGKILL')
        resolve()
      }, 3_000).unref()
      process.once('close', () => {
        clearTimeout(timeout)
        resolve()
      })
      process.kill('SIGTERM')
    })
  })
}
