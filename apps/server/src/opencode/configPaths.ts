import fs from 'node:fs'
import path from 'node:path'

export function opencodeConfigPaths(home: string, env: NodeJS.ProcessEnv) {
  const directory = path.resolve(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode')
  const defaults = ['config.json', 'opencode.json', 'opencode.jsonc'].map((name) => path.join(directory, name))
  const explicit = env.OPENCODE_CONFIG ? path.resolve(env.OPENCODE_CONFIG) : undefined
  const writable = explicit ?? defaults.findLast((file) => fs.existsSync(file)) ?? defaults[1]
  const files = [...new Set(explicit ? [...defaults, explicit] : defaults)]
  return { directory, files, writable, explicit, defaults }
}
