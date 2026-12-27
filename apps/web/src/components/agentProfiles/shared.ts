import type { AgentProfile, AgentProfileId, AgentProfilesResponse, NativeAgentProfile } from '@aiveos/protocol'

export const AGENT_NAMES: Record<AgentProfileId, string> = {
  codex: 'Codex',
  claude: 'Claude',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
}

export function isNative(profile?: AgentProfile): profile is NativeAgentProfile {
  return Boolean(profile && 'sourcePath' in profile)
}

export type Panel =
  | { kind: 'native-login' }
  | { kind: 'edit'; profile?: AgentProfile }
  | { kind: 'menu'; profile: AgentProfile }
  | { kind: 'delete'; profile: AgentProfile }
  | { kind: 'activate'; profile?: AgentProfile }

export const EMPTY_DATA: AgentProfilesResponse = {
  data: { codex: [], claude: [], opencode: [], antigravity: [] },
  active: { codex: null, claude: null, opencode: null, antigravity: null },
}

export function editorSnapshot(
  name: string,
  baseUrl: string,
  model: string,
  providerId: string,
  aliases: Record<string, string>,
  models: string[],
  contextWindows: Record<string, number>,
) {
  return JSON.stringify([
    name.trim(),
    baseUrl.trim(),
    model.trim(),
    providerId,
    Object.entries(aliases)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => [key, value.trim()]),
    [...models].sort(),
    Object.entries(contextWindows).sort(([a], [b]) => a.localeCompare(b)),
  ])
}
