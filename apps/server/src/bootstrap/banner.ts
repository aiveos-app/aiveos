import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import fastifyStatic from '@fastify/static'
import type { Config } from '../config.js'
import { staticAssetHeaders } from '../http/compression.js'

export async function registerStaticWebAssets(app: FastifyInstance, config: Config): Promise<void> {
  if (fs.existsSync(config.webDist)) {
    await app.register(fastifyStatic, { root: config.webDist, index: false, setHeaders: staticAssetHeaders })

    // With `index: false`, @fastify/static answers 403 for any path that
    // resolves to a directory — including `/` itself, which is exactly where the
    // app lives. A static route beats its wildcard, so this wins.
    app.get('/', (_req, reply) => reply.sendFile('index.html'))

    // SPA fallback: anything that is not /api or /ws renders the app shell.
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
        return reply.code(404).send({ error: 'not found' })
      }
      return reply.sendFile('index.html')
    })
    app.log.info({ webDist: config.webDist }, 'serving built web assets')
  } else {
    app.log.info(
      { webDist: config.webDist },
      'no built web assets found — run the Vite dev server (npm run dev:web) or `npm run build`',
    )
  }
}

export function printStartupBanner(log: FastifyBaseLogger, config: Config, serviceToken: string | undefined): void {
  if (serviceToken) {
    log.info({ port: config.port }, 'private runner execution service (loopback, bridge authentication required)')
    return
  }
  const lines: string[] = []
  const lan = lanAddresses()

  lines.push('')
  lines.push('  AiveOS is running')
  lines.push('')
  for (const addr of lan) lines.push(`    phone  ->  http://${addr}:${config.port}`)
  if (!lan.length) lines.push(`    local  ->  http://localhost:${config.port}`)
  lines.push('')

  if (config.authDisabled) {
    lines.push('  AUTH DISABLED — anyone who can reach this port controls your machine.')
  } else {
    const generated = readGeneratedPin(config.stateDir)
    if (generated) {
      lines.push(`  PIN:  ${generated}`)
      lines.push('  (auto-generated; set AIVEOS_PIN to choose your own)')
    } else {
      lines.push('  PIN:  as configured via AIVEOS_PIN')
    }
  }

  lines.push('')
  lines.push(`  workspaces: ${config.workspaceRoots.join(', ')}`)
  lines.push('')
  log.info(lines.join('\n'))
}

function lanAddresses(): string[] {
  const out: string[] = []
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) out.push(iface.address)
    }
  }
  return out
}

function readGeneratedPin(stateDir: string): string | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'))
    return raw?.generatedPin
  } catch {
    return undefined
  }
}
