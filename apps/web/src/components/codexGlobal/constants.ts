import { BookOpen, Brain, Cable, Puzzle, Sparkles, Workflow } from 'lucide-react'
import type { GlobalSettingsAgent } from '@aiveos/protocol'

export const CATEGORIES = [
  { id: 'rules' as const, title: '固定规则', description: '每个项目都遵循的指令', icon: BookOpen },
  { id: 'skills' as const, title: 'Skills', description: '可复用的工作流', icon: Sparkles },
  { id: 'memory' as const, title: '记忆', description: '长期保留的偏好与经验', icon: Brain },
  { id: 'mcp' as const, title: 'MCP 服务', description: '连接外部工具和数据源', icon: Cable },
  { id: 'plugins' as const, title: '插件', description: '安装和管理扩展', icon: Puzzle },
  { id: 'hooks' as const, title: 'Hooks', description: '为会话和工具事件配置自动操作', icon: Workflow },
]

export type Setting = (typeof CATEGORIES)[number]['id']

export const AGENT_NAMES: Record<GlobalSettingsAgent, string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
}

export const OPENCODE_HOOK_TEMPLATE = `export default {
  id: 'aiveos.hooks',
  async setup(ctx) {
    await ctx.tool.hook('execute.after', (event) => {
      // Add your handler here.
    })
  },
}
`

const ERRORS: Record<string, string> = {
  codex_global_invalid_path: '文件位置超出全局文档目录。',
  codex_global_not_found: '文件已不存在，请刷新列表。',
  codex_global_not_file: '此路径是目录，无法作为文件编辑。',
  codex_global_not_text: '此文件不是可编辑的文本。',
  codex_global_read_only: '文件过大或不是 UTF-8 编码，当前仅可浏览。',
  codex_global_too_large: '内容超过 512 KB，无法保存。',
  codex_global_invalid_text: '请输入有效的文本内容，大小不超过 512 KB。',
  codex_global_invalid_skill_name: '技能目录名限 1–64 个小写字母、数字和连字符，首尾须为字母或数字。',
  codex_global_invalid_skill: 'SKILL.md 需要以 YAML 头部开始，并包含非空的 name 和 description。',
  codex_global_skill_exists: '同名技能目录已存在，请使用其他名称。',
  codex_global_changed: '文件已被其他程序修改。草稿已保留，请重新读取文件后合并修改。',
  codex_global_io_error: '无法读写执行机上的文件，请检查文件权限后重试。',
}

export function errorLabel(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return ERRORS[message] ?? message
}

export function formatGlobalEntrySubtitle(entry: {
  source: string
  title: string
  relativePath: string
  exists: boolean
}) {
  return [
    entry.source,
    entry.relativePath !== entry.title ? entry.relativePath : undefined,
    !entry.exists ? '尚未创建' : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
}
