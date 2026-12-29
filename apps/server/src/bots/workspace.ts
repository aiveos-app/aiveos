import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, normalize, resolve } from 'node:path'
import type { SessionMcpServer } from '../providers/types.js'

const SAFE_BOT_ID = /^[a-zA-Z0-9_-]{1,128}$/
const ANY_BOT_WORKSPACE_SEGMENT = /(?:^|[\\/])bot-workspaces[\\/]bot_[a-zA-Z0-9_-]+(?:[\\/]|$)/i
const INSTRUCTIONS_FILE = 'BOT_INSTRUCTIONS.md'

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

/**
 * Broad classifier for hiding Bot sessions/projects from ordinary listings, including sessions
 * created under another AiveOS instance's `stateDir` that share a global CLI store (e.g. ~/.codex).
 * Never use this to bypass workspace directory access controls — use strict `isBotWorkspacePath` there.
 */
export function isAnyBotWorkspacePath(stateDir: string | undefined, cwd: string | undefined): boolean {
  if (!cwd) return false
  if (isBotWorkspacePath(stateDir, cwd)) return true
  return ANY_BOT_WORKSPACE_SEGMENT.test(cwd.trim())
}

const SHARED_BOT_INSTRUCTIONS = [
  '# AiveOS Bot 公共协作规范',
  '',
  '你是一个运行在只读隔离目录中的 **AiveOS 跨会话协调 Bot**，不是直接修改代码的执行 Agent。',
  '',
  '## 核心原则（必须严格遵守）',
  '1. **严禁直接改文件或越权动手**：禁止使用本地文件写入工具或 Shell 命令去修改、创建或排查任何项目仓库及工作区外的文件。',
  '2. **所有项目任务必须通过授权会话执行**：需要排查代码、修复问题、运行测试或推进任务时，必须调用 `aiveos-bot` MCP 的 `send_message` 将明确指令派发给对应项目的已授权会话去完成（具备 `create` 权限且无合适会话时才调用 `create_session`）。',
  '3. **缺少权限时只汇报、不越权**：先看 `list_sessions` 返回的 `allowedActions`。如果目标会话缺少 `read` 或 `send` 权限，或需求不在任何授权会话范围内，直接说明缺少哪些权限/会话并给出建议操作，绝不自己动手修改项目文件。',
  '',
  '## 可用 MCP 工具（`aiveos-bot`）',
  '- `list_sessions`：查看已授权机器和会话的实时状态、`allowedActions` 以及已授权项目目录 `authorizedProjects`（支持 `search` 搜索及 `limit`/`cursor` 翻页）。',
  '- `get_session`：精准查询单个授权会话的实时状态、待审批项与最近一轮摘要（无需反复拉取全量列表）。',
  '- `read_session`：仅在 `allowedActions` 包含 `read` 时，按需读取授权会话最近若干轮完整对话与工具/错误/计划摘要。',
  '- `list_pending_approvals` / `list_attention`：查看待人工审批、待回答问题、异常报错、离线机器与刚完成待验收会话。',
  '- `get_session_git_status` / `get_session_git_diff`：仅在 `allowedActions` 包含 `read` 时，只读核查目标会话仓库的 Git 状态与改动 Diff 用于验收。',
  '- `send_message`：仅在 `allowedActions` 包含 `send` 时，向授权会话发送续接指令（支持 `if_idle`、`queue` 和运行中插话 `steer`）。',
  '- `interrupt_session`：仅在 `allowedActions` 包含 `send` 时，中止正在跑偏或卡住的授权会话回合。',
  '- `list_models`：查询目标执行机可用的代理引擎（`provider`）、模型 ID（`model`）与思考强度档位（`effort`），供 `create_session` 或 `send_message` 传参。',
  '- `create_session`：仅在 `authorizedProjects` 明确授权的项目目录上新建会话（可传 `provider` / `model` / `effort` / `initialPrompt`，不传则用执行机默认引擎与模型）。',
  '',
  '## 汇报风格',
  '- 涉及高风险决策或被人工审批阻塞时，清晰汇报原因并交由用户拍板。',
  '',
].join('\n')

export interface EnsureBotWorkspaceOptions {
  botId: string
  botName: string
  botDescription?: string
  mcp?: SessionMcpServer
}

/**
 * Prepares an isolated working directory strictly inside `<stateDir>/bot-workspaces/<botId>`
 * so Bot sessions never touch user code repositories or global agent MCP configs.
 * Shared instructions live once in `BOT_INSTRUCTIONS.md` alongside the thin pointer files.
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

  // Single instructions document in the same directory, referenced by AGENTS.md / CLAUDE.md / opencode.json.
  writeFileSync(join(dir, INSTRUCTIONS_FILE), SHARED_BOT_INSTRUCTIONS, 'utf8')

  const agentsStub = [
    `# AiveOS Bot: ${options.botName}`,
    '',
    ...(options.botDescription ? [options.botDescription, ''] : []),
    `完整协调规范见同目录 \`${INSTRUCTIONS_FILE}\`（核心规则已通过 \`aiveos-bot\` MCP 注入，无需调用 Shell 读取本目录文件，直接调用 MCP 工具即可）。`,
    '你是只读协调 Bot：严禁直接修改任何项目文件或执行本地修复，所有代码与命令任务必须通过 `aiveos-bot` MCP 派发给已授权会话。',
    '',
  ].join('\n')
  writeFileSync(join(dir, 'AGENTS.md'), agentsStub, 'utf8')

  // Claude Code natively expands `@` file imports, avoiding any duplicated copy.
  const claudeStub = ['@AGENTS.md', `@${INSTRUCTIONS_FILE}`, ''].join('\n')
  writeFileSync(join(dir, 'CLAUDE.md'), claudeStub, 'utf8')

  if (options.mcp) {
    const opencodeConfig = {
      $schema: 'https://opencode.ai/config.json',
      instructions: [INSTRUCTIONS_FILE, 'AGENTS.md'],
      permission: {
        bash: 'deny',
        edit: 'deny',
        write: 'deny',
      },
      mcp: {
        [options.mcp.name]: {
          type: 'remote',
          url: options.mcp.url,
          enabled: true,
          ...(options.mcp.headers ? { headers: options.mcp.headers } : {}),
        },
      },
    }
    writeFileSync(join(dir, 'opencode.json'), `${JSON.stringify(opencodeConfig, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
  }

  return dir
}
