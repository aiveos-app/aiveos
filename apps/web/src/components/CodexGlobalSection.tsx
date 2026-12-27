import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { GlobalSettingsAgent } from '@aiveos/protocol'
import {
  CodexHooksSettingsSheet,
  CodexMcpSettingsSheet,
  CodexPluginsSettingsSheet,
  OpencodePluginsSettingsSheet,
} from './CodexExtensionSettings'
import { AGENT_NAMES, CATEGORIES, type Setting, formatGlobalEntrySubtitle } from './codexGlobal/constants'
import { CodexGlobalManager } from './codexGlobal/CodexGlobalManager'

export { CodexGlobalManager, formatGlobalEntrySubtitle }

export default function CodexGlobalSection({ agent = 'codex' }: { agent?: GlobalSettingsAgent }) {
  const [category, setCategory] = useState<Setting | null>(null)
  const close = () => setCategory(null)
  const nativeMemory = agent === 'codex' || agent === 'claude'
  const categories = nativeMemory ? CATEGORIES : CATEGORIES.filter(({ id }) => id !== 'memory')
  return (
    <section aria-label={AGENT_NAMES[agent] + ' 全局设置'}>
      <h2 className="mb-2 text-xs font-medium text-muted-foreground">全局设置</h2>
      <div className="divide-y divide-border/50">
        {categories.map(({ id, title, description, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setCategory(id)}
            className="flex min-h-[72px] w-full items-center gap-4 py-3 text-left transition-colors active:bg-secondary/50 focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Icon aria-hidden="true" strokeWidth={1.5} className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-medium text-foreground">{title}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {agent === 'claude' && id === 'memory'
                  ? '按项目保存的自动记忆'
                  : agent === 'antigravity' && id === 'rules'
                    ? '全局指令和 /learn 保存的规则'
                    : agent === 'opencode' && id === 'hooks'
                      ? '编辑注册事件处理器的本地插件'
                      : description}
              </span>
            </span>
            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/50" />
          </button>
        ))}
      </div>
      <p className="mt-3 text-xs leading-5 text-muted-foreground">适用于当前执行机上的所有项目</p>
      {category === 'mcp' && <CodexMcpSettingsSheet agent={agent} onClose={close} />}
      {category === 'plugins' &&
        (agent === 'opencode' ? (
          <OpencodePluginsSettingsSheet onClose={close} />
        ) : (
          <CodexPluginsSettingsSheet agent={agent} onClose={close} />
        ))}
      {category === 'hooks' && agent !== 'opencode' && <CodexHooksSettingsSheet agent={agent} onClose={close} />}
      {(category === 'rules' ||
        category === 'skills' ||
        category === 'memory' ||
        (category === 'hooks' && agent === 'opencode')) && (
        <CodexGlobalManager agent={agent} category={category} onClose={close} />
      )}
    </section>
  )
}
