import { ContextMenu } from 'radix-ui'
import { Loader2, RotateCcw, Settings2, Trash2 } from 'lucide-react'
import type { BotSessionRecord, BotSummary } from '@aiveos/protocol'
import { getRunnerSocket } from '../../../lib/ws'
import { BotIcon, botBadgeClass } from '../../BotIcon'
import { BOT_STATUS_META, type BotRowStatus, CONTEXT_MENU_ITEM_CLASS, summarizeBot } from './botSidebarUtils'

export function BotListRow({
  bot,
  primaryChat,
  primaryScope,
  mobile,
  isActive,
  isOpening,
  botStatus,
  isUnread,
  resetting,
  runnerName,
  registerRowRef,
  onOpenChat,
  onEdit,
  onReset,
  onToggleEnabled,
  onDelete,
}: {
  bot: BotSummary
  primaryChat?: BotSessionRecord
  primaryScope?: string
  mobile: boolean
  isActive: boolean
  isOpening: boolean
  botStatus: BotRowStatus
  isUnread: boolean
  resetting: boolean
  runnerName: (id?: string) => string | undefined
  registerRowRef: (botId: string, element: HTMLDivElement | null) => void
  onOpenChat: () => void
  onEdit: () => void
  onReset: () => void
  onToggleEnabled: () => void
  onDelete: () => void
}) {
  const showUnread = isUnread && botStatus === 'idle'
  const statusMeta = BOT_STATUS_META[botStatus]
  const effectiveDotClass = statusMeta.dotClass ?? (showUnread ? 'bg-unread' : undefined)
  const effectiveBadgeClass = statusMeta.badgeClass ?? (showUnread ? 'text-unread' : undefined)
  const effectiveLabel = showUnread ? '未读' : statusMeta.label

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          ref={(el) => registerRowRef(bot.id, el)}
          className={`group flex items-center gap-1 transition-[background-color,transform] duration-100 ${
            mobile ? 'rounded-2xl active:scale-[0.992]' : 'rounded-lg'
          } ${isActive ? 'bg-secondary text-foreground' : 'hover:bg-secondary/50'}`}
        >
          <button
            type="button"
            disabled={isOpening}
            title={`${bot.name} · ${effectiveLabel}`}
            onClick={onOpenChat}
            className={`flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-60 ${
              mobile ? 'px-3 py-3' : 'gap-2.5 px-2.5 py-2'
            }`}
          >
            <div
              className={`relative flex shrink-0 items-center justify-center ring-1 ${
                mobile ? 'size-10 rounded-xl' : 'size-7 rounded-md'
              } ${botBadgeClass(bot.icon)} ${bot.enabled ? '' : 'opacity-55'}`}
            >
              {isOpening ? (
                <Loader2 className={`${mobile ? 'size-4' : 'size-3.5'} animate-spin text-primary`} />
              ) : (
                <BotIcon icon={bot.icon} className={mobile ? 'size-5' : 'size-4'} />
              )}
              {effectiveDotClass && (
                <span
                  aria-hidden="true"
                  className={`absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background ${effectiveDotClass}`}
                />
              )}
              <span className="sr-only">{effectiveLabel}</span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  className={`min-w-0 truncate text-foreground ${showUnread ? 'font-semibold' : 'font-medium'} ${mobile ? 'text-sm' : 'text-xs'}`}
                >
                  {bot.name}
                </span>
                {effectiveBadgeClass && (
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-medium ${
                      mobile ? 'text-[11px]' : 'text-[10px]'
                    } ${effectiveBadgeClass}`}
                  >
                    <span
                      aria-hidden="true"
                      className={`size-1.5 shrink-0 rounded-full bg-current ${
                        statusMeta.pulse ? 'motion-safe:animate-pulse' : ''
                      }`}
                    />
                    {effectiveLabel}
                  </span>
                )}
              </div>
              <div className={`truncate text-muted-foreground ${mobile ? 'text-xs' : 'text-[10px]'}`}>
                {summarizeBot(bot, runnerName)}
              </div>
            </div>
          </button>
          <button
            type="button"
            title="配置 Bot 与权限"
            onClick={(e) => {
              e.stopPropagation()
              onEdit()
            }}
            className={`mr-1.5 shrink-0 rounded-md text-muted-foreground transition-opacity hover:bg-secondary hover:text-foreground ${
              mobile ? 'p-2.5 opacity-90' : `p-1.5 ${isActive ? 'opacity-100' : 'opacity-60 group-hover:opacity-100'}`
            }`}
          >
            <Settings2 className={mobile ? 'size-4' : 'size-3.5'} />
          </button>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          aria-label={`${bot.name} 操作`}
          collisionPadding={8}
          className="z-50 min-w-40 rounded-lg border border-border bg-popover p-1 text-foreground shadow-xl"
        >
          <ContextMenu.Item className={CONTEXT_MENU_ITEM_CLASS} onSelect={onOpenChat}>
            打开对话
          </ContextMenu.Item>
          {primaryChat && primaryScope !== undefined && (
            <ContextMenu.Item
              className={CONTEXT_MENU_ITEM_CLASS}
              onSelect={() =>
                void getRunnerSocket(primaryScope).setSessionUnread(primaryChat.sessionId, !isUnread, {
                  manual: !isUnread,
                })
              }
            >
              {isUnread ? '标为已读' : '标为未读'}
            </ContextMenu.Item>
          )}
          <ContextMenu.Item className={CONTEXT_MENU_ITEM_CLASS} onSelect={onEdit}>
            <Settings2 className="size-3.5 text-muted-foreground" />
            设置与权限
          </ContextMenu.Item>
          <ContextMenu.Separator className="my-1 h-px bg-border" />
          <ContextMenu.Item className={CONTEXT_MENU_ITEM_CLASS} disabled={resetting || !bot.enabled} onSelect={onReset}>
            <RotateCcw className="size-3.5 text-muted-foreground" />
            重置对话
          </ContextMenu.Item>
          <ContextMenu.Item className={CONTEXT_MENU_ITEM_CLASS} onSelect={onToggleEnabled}>
            {bot.enabled ? '停用此 Bot' : '启用此 Bot'}
          </ContextMenu.Item>
          <ContextMenu.Separator className="my-1 h-px bg-border" />
          <ContextMenu.Item className={`${CONTEXT_MENU_ITEM_CLASS} text-destructive`} onSelect={onDelete}>
            <Trash2 className="size-3.5" />
            删除 Bot
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
