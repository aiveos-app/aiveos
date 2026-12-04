import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { codexNativeModelProvider, migrateCodexConfig } from './codexNativeProvider.js'
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser'

const homes: string[] = []
function home(config?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-provider-'))
  homes.push(dir)
  if (config !== undefined) fs.writeFileSync(path.join(dir, 'config.toml'), config)
  return dir
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of homes.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Codex native provider identity', () => {
  it('preserves the configured key and casing without mistaking nested settings for it', () => {
    expect(
      codexNativeModelProvider(home('model_provider = "OpenAI"\n[model_providers.OpenAI]\nname = "Gateway"\n')),
    ).toBe('OpenAI')
    expect(codexNativeModelProvider(home('[profiles.work]\nmodel_provider = "custom"\n'))).toBe('openai')
  })

  it('uses the Codex built-in default when config or provider is absent', () => {
    expect(codexNativeModelProvider(home())).toBe('openai')
    expect(codexNativeModelProvider(home('model = "example"\n'))).toBe('openai')
  })

  it('respects CODEX_HOME instead of reading an unrelated user configuration', () => {
    vi.stubEnv('CODEX_HOME', home('model_provider = "work.gateway"\n'))
    expect(codexNativeModelProvider()).toBe('work.gateway')
  })

  it('preserves the built-in OpenAI ID even when a similarly named custom provider exists', () => {
    const dir = home('[model_providers.aiveos-openai]\nname = "Other gateway"\n')
    expect(codexNativeModelProvider(dir, true)).toBe('openai')
    expect(codexNativeModelProvider(dir)).toBe('openai')
    expect(codexNativeModelProvider(home('model_provider = "custom"\n'), true)).toBe('custom')
  })

  it('migrates legacy native URL definitions in table, dotted and inline forms', () => {
    for (const legacy of [
      '[model_providers.openai]\nname = "openai"\nbase_url = "https://old.test/v1"\nwire_api = "responses"\n',
      'model_providers.openai.name = "openai"\nmodel_providers.openai.base_url = "https://old.test/v1"\nmodel_providers.openai.wire_api = "responses"\n',
      'model_providers = { openai = { name = "openai", base_url = "https://old.test/v1", wire_api = "responses" } }\n',
    ]) {
      const original = `model = "old"\n${legacy}[mcp_servers.keep]\ncommand = "test"\n`
      const migrated = migrateCodexConfig(original)
      const config = getStaticTOMLValue(parseTOML(migrated))
      expect(config).toMatchObject({
        model: 'old',
        openai_base_url: 'https://old.test/v1',
        mcp_servers: { keep: { command: 'test' } },
      })
      expect(config.model_providers ?? {}).not.toHaveProperty('openai')
      expect(migrateCodexConfig(migrated)).toBe(migrated)
    }
  })

  it('retains legacy custom auth and settings under an unused provider key', () => {
    const original =
      'model_provider = "openai"\n[model_providers.openai]\nname = "Gateway"\nenv_key = "PRIVATE_KEY"\n[model_providers.openai.http_headers]\nextra = "keep"\n[model_providers.openai-custom]\nname = "Existing"\n[profiles.work]\nmodel_provider = "openai"\n'
    const migrated = migrateCodexConfig(original)
    expect(getStaticTOMLValue(parseTOML(migrated))).toMatchObject({
      model_provider: 'openai-custom-2',
      model_providers: {
        'openai-custom-2': { name: 'Gateway', env_key: 'PRIVATE_KEY', http_headers: { extra: 'keep' } },
        'openai-custom': { name: 'Existing' },
      },
      profiles: { work: { model_provider: 'openai-custom-2' } },
    })
    expect(migrateCodexConfig(migrated)).toBe(migrated)
  })

  it('does not silently replace an unreadable or malformed config with another provider', () => {
    expect(() => codexNativeModelProvider(home('model_provider = ['))).toThrow()
    const dir = home()
    fs.mkdirSync(path.join(dir, 'config.toml'))
    expect(() => codexNativeModelProvider(dir)).toThrow()
  })
})
