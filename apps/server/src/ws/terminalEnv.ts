import path from 'node:path'
import type { Config } from '../config.js'
import { stripPm2Metadata } from '../system/pm2.js'

const PRIVATE_KEYS = new Set([
  'NPM_CONFIG_PREFIX',
  'NPM_CONFIG_LOCAL_PREFIX',
  'NPM_CONFIG_GLOBAL_PREFIX',
  'NPM_CONFIG_PRODUCTION',
  'NPM_CONFIG_OMIT',
  'NPM_CONFIG_BUILD_FROM_SOURCE',
  'NPM_EXECPATH',
  'NPM_NODE_EXECPATH',
  'INIT_CWD',
  'NODE_ENV',
  'NODE_USE_ENV_PROXY',
  'NODE_APP_INSTANCE',
  'PM2_HOME',
  'PORT',
  'CODEX_PORT',
  'CODEX_WS_URL',
  'OPENCODE_PORT',
  'OPENCODE_ATTACH_URL',
  'OPENCODE_URL',
  'OPENCODE_SERVER_PASSWORD',
  'OPENCODE_PASSWORD',
  'OPENCODE_SERVICE_FILE',
  'OPENCODE_NO_ATTACH',
  'PWD',
  'OLDPWD',
])

/** Give the interactive shell the user's environment without the runner's private settings. */
export function terminalEnvironment(
  config: Pick<Config, 'installDir' | 'releaseDir'>,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env = { ...source }
  stripPm2Metadata(env)
  const managerDir = path.join(config.installDir, 'manager')
  const privateBins = [
    managerDir,
    path.join(config.releaseDir, 'node_modules', '.bin'),
    path.join(config.releaseDir, 'apps', 'server', 'node_modules', '.bin'),
  ]
  const inPrivateDir = (entry: string) =>
    privateBins.some((dir) => {
      if (!path.isAbsolute(entry)) return false
      const relative = path.relative(dir, entry)
      return (
        relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
      )
    })
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    const name = key.toUpperCase()
    if (PRIVATE_KEYS.has(name) || /^(AIVEOS_|PM2_|PM_|AXM_|NPM_LIFECYCLE_|NPM_PACKAGE_)/.test(name)) continue
    result[key] =
      name === 'PATH'
        ? value
            .split(path.delimiter)
            .filter((entry) => !inPrivateDir(entry))
            .join(path.delimiter)
        : value
  }
  result.TERM = 'xterm-256color'
  return result
}
