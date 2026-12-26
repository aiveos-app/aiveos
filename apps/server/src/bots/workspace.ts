import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, normalize, resolve } from 'node:path'
import type { SessionMcpServer } from '../providers/types.js'

const SAFE_BOT_ID = /^[a-zA-Z0-9_-]{1,128}$/

function norm(value: string): string {
  const full = normalize(resolve(value))
  return process.platform === 'win32' ? full.toLowerCase() : full
}

export function botWorkspacesRoot(stateDir: string): string {
  return resolve(stateDir, 'bot-workspaces')
}

export function botWorkspaceDir(stateDir: string, botId: string): string {
  if (!SAFE_BOT_ID.test(botId)) throw new Error('invalid_bot_id')
  return resolve(botWorkspacesRoot(stateDir), botId)
}

export function isBotWorkspacePath(stateDir: string | undefined, cwd: string | undefined): boolean {
  if (!stateDir || !cwd) return false
  const root = norm(botWorkspacesRoot(stateDir))
  const candidate = norm(cwd)
  const sep = process.platform === 'win32' ? '\\' : '/'
  return candidate === root || candidate.startsWith(`${root}${sep}`)
}

export interface EnsureBotWorkspaceOptions {
  botId: string
  botName: string
  botDescription?: string
  mcp?: SessionMcpServer
}

/**
 * Prepares an isolated working directory strictly inside `<stateDir>/bot-workspaces/<botId>`
 * so Bot sessions never touch user code repositories or global agent MCP configs.
 */
export function ensureBotWorkspace(stateDir: string, options: EnsureBotWorkspaceOptions): string {
  const dir = botWorkspaceDir(stateDir, options.botId)
  mkdirSync(dir, { recursive: true, mode: 0o700 })

  // Place a minimal git repository boundary inside the Bot workspace so agents
  // (Codex/Claude/OpenCode/Git) stop parent-directory traversal here and never
  // inherit AGENTS.md / CLAUDE.md or git context from a parent repo.
  const gitDir = join(dir, '.git')
  if (!existsSync(gitDir)) {
    mkdirSync(join(gitDir, 'objects'), { recursive: true, mode: 0o700 })
    mkdirSync(join(gitDir, 'refs', 'heads'), { recursive: true, mode: 0o700 })
    writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  }

  const instructions = [
    `# AiveOS Bot: ${options.botName}`,
    '',
    ...(options.botDescription ? [options.botDescription, ''] : []),
    '你当前运行在 AiveOS 为该 Bot 分配的**独立隔离工作目录**中，与其他项目目录和普通会话完全隔离。',
    '',
    '## 可用能力（通过 `aiveos-bot` MCP 工具）',
    '- `list_sessions`：查看已授权机器和会话的实时状态（无需猜测）。',
    '- `read_session`：按需读取指定授权会话最近若干轮对话记录用于总结和排障。',
    '- `list_pending_approvals`：查看待人工审批或待回答的问题。',
    '- `send_message`：向已授权发消息的会话发送续接指令（自动遵守审批阻塞与人工避让规则）。',
    '- `create_session`：仅在明确授权的项目目录上新建会话。',
    '',
    '## 边界',
    '- 严禁绕过 MCP 直接扫描或修改未授权的本机项目目录。',
    '- 涉及高风险决策或被人工审批阻塞时，清晰汇报原因并交由用户拍板。',
    '',
  ].join('\n')

  writeFileSync(join(dir, 'AGENTS.md'), instructions, 'utf8')
  writeFileSync(join(dir, 'CLAUDE.md'), instructions, 'utf8')

  if (options.mcp) {
    const opencodeConfig = {
      $schema: 'https://opencode.ai/config.json',
      mcp: {
        [options.mcp.name]: {
          type: 'remote',
          url: options.mcp.url,
          enabled: true,
          ...(options.mcp.headers ? { headers: options.mcp.headers } : {}),
        },
      },
    }
    writeFileSync(join(dir, 'opencode.json'), `${JSON.stringify(opencodeConfig, null, 2)}\n`, 'utf8')
  }

  return dir
}
