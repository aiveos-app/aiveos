import type { RefObject } from 'react'
import {
  ArrowUp,
  FileCode2,
  Image as ImageIcon,
  LoaderCircle,
  Mic,
  Plus,
  Shield,
  ShieldAlert,
  Square,
  TriangleAlert,
} from 'lucide-react'
import type { FileFindEntry } from '@aiveos/protocol'
import type { PreparedImage } from '../../lib/image'
import { PERMISSIONS, type PermissionCard } from '../../lib/permission'
import { speechSupported } from '../../lib/speech'
import ComposerModelPicker, { type ComposerModelGroup, type ModelPickerPanel } from '../ComposerModelPicker'
import { Button } from '../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

/* The trigger sits inside the composer box, which already carries the only
 * border, so every borderless trigger below undoes the base styling by hand.
 * The `dark:` overrides are spelled out because tailwind-merge does NOT merge
 * across variant modifiers: the base's `dark:bg-input/30` survives a plain
 * `bg-transparent` and would paint a grey pill on a phone in dark mode.
 * `[&>svg]:hidden` drops the chevron SelectTrigger always renders -- the model
 * chip draws one shared arrow for both of its selects.
 *
 * 44px, not the base 36px: this is the app's touch-target floor, and the row
 * these sit in is already 44px tall because of the two `.tap` buttons flanking
 * them -- so the height costs no layout, it only stops the triggers from being
 * the one thing in the row you can miss.
 *
 * The height MUST be written as `data-[size=default]:h-11`. SelectTrigger takes
 * it from a data-variant selector, which outranks a plain `h-11` -- and
 * tailwind-merge will not cancel across variant modifiers anyway. Measured:
 * with a bare `h-11` these render 36px. */
const BARE_TRIGGER =
  'h-11 gap-0 rounded-lg border-0 bg-transparent text-[13px] font-medium shadow-none focus-visible:ring-2 data-[size=default]:h-11 dark:bg-transparent dark:hover:bg-secondary/50 [&>svg]:hidden'

const DESKTOP_TRIGGER =
  'h-7 gap-1 rounded-md border-0 bg-transparent text-xs shadow-none data-[size=default]:h-7 dark:bg-transparent dark:hover:bg-secondary [&>svg]:size-3'

export function ComposerImageAttachments({
  images,
  desktop,
  onRemove,
}: {
  images: PreparedImage[]
  desktop: boolean
  onRemove: (index: number) => void
}) {
  if (images.length === 0) return null
  return (
    <div className={`flex flex-wrap items-center gap-2 ${desktop ? 'px-3 pt-3' : 'px-1.5 pt-1'}`}>
      {images.map((image, index) => (
        <div key={`${image.dataUrl.slice(-24)}-${index}`} className="relative">
          <img
            src={image.dataUrl}
            alt={`待发送图片 ${index + 1}`}
            className={`rounded-lg border border-border object-cover ${desktop ? 'size-10' : 'size-12'}`}
          />
          {/* size="icon-xs" is size-6 -- deliberately not `.tap`, since a
              44px hit area centred on this corner would swallow a third of
              the 48px thumbnail it sits on. */}
          <Button
            type="button"
            variant="secondary"
            size="icon-xs"
            onClick={() => onRemove(index)}
            className="absolute -right-1.5 -top-1.5 rounded-full shadow-md"
            aria-label={`移除第 ${index + 1} 张图片`}
          >
            ×
          </Button>
        </div>
      ))}
      <span className="text-[11px] text-muted-foreground">
        {images.length} 张 · {Math.round(images.reduce((sum, i) => sum + i.bytes, 0) / 1024)} KB
      </span>
    </div>
  )
}

export function ComposerSlashMenu({
  matches,
  activeIndex,
  activeRef,
  desktop,
  onSelect,
}: {
  matches: string[]
  activeIndex: number
  activeRef: RefObject<HTMLButtonElement | null>
  desktop: boolean
  onSelect: (name: string) => void
}) {
  return (
    <div className={`scroll-y mb-1 max-h-[38dvh] border-b border-border pb-1 ${desktop ? 'px-1 py-1' : ''}`}>
      {matches.map((command, i) => (
        <button
          key={command}
          ref={i === activeIndex ? activeRef : undefined}
          type="button"
          // Keeps the phone's keyboard up: without it, tapping a row
          // blurs the textarea first and the menu closes under the finger.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(command)}
          className={`flex w-full items-center rounded-lg px-2 text-left font-mono ${desktop ? 'py-1.5 text-xs' : 'py-2 text-[13px]'} ${
            i === activeIndex ? 'bg-secondary text-foreground' : 'text-muted-foreground'
          }`}
        >
          /{command}
        </button>
      ))}
    </div>
  )
}

export function ComposerMentionMenu({
  entries,
  activeIndex,
  desktop,
  onSelect,
}: {
  entries: FileFindEntry[]
  activeIndex: number
  desktop: boolean
  onSelect: (entry: FileFindEntry) => void
}) {
  return (
    <div className={`scroll-y mb-1 max-h-[36dvh] border-b border-border pb-1 ${desktop ? 'px-1 py-1' : ''}`}>
      {entries.map((entry, i) => (
        <button
          key={entry.path}
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(entry)}
          className={`flex w-full items-center gap-2 rounded-lg px-2 text-left font-mono ${desktop ? 'py-1.5 text-xs' : 'py-2 text-[13px]'} ${
            i === activeIndex ? 'bg-secondary text-foreground' : 'text-muted-foreground'
          }`}
        >
          <FileCode2 aria-hidden="true" className="size-3.5 shrink-0 text-primary/80" />
          <span className="truncate">{entry.relativePath}</span>
        </button>
      ))}
    </div>
  )
}

export function ComposerToolbar({
  desktop,
  visible,
  disabled,
  preparing,
  toolsOpen,
  onToolsOpenChange,
  onPickImage,
  onToggleDictation,
  openSelect,
  onOpenSelectChange,
  permission,
  onPermissionChange,
  cards,
  fullAccessUnavailable,
  runnerId,
  agent,
  model,
  effort,
  onEffortChange,
  onRetryModels,
  showStop,
  canSend,
  sendStatus,
  sendLabel,
  sendShortcut,
  onStop,
  onSend,
}: {
  desktop: boolean
  visible: boolean
  disabled?: boolean
  preparing: boolean
  toolsOpen: boolean
  onToolsOpenChange: (open: boolean) => void
  onPickImage: () => void
  onToggleDictation: () => void
  openSelect: 'permission' | ModelPickerPanel | null
  onOpenSelectChange: (next: 'permission' | ModelPickerPanel | null) => void
  permission?: PermissionCard
  onPermissionChange: (permission: PermissionCard) => void
  cards: PermissionCard[]
  fullAccessUnavailable?: boolean
  runnerId: string
  agent?: { id: string; choices: ComposerModelGroup[]; onModelChange: (provider: string, model: string) => void }
  model: string
  effort: string
  onEffortChange: (effort: string) => void
  onRetryModels?: () => void
  showStop: boolean
  canSend: boolean
  sendStatus?: string
  sendLabel: string
  sendShortcut: string
  onStop: () => void
  onSend: () => void
}) {
  const triggerClass = desktop ? DESKTOP_TRIGGER : BARE_TRIGGER
  const permissionWarns = permission === 'unattended' || permission === 'auto'
  const permissionGlyph =
    permission === 'unattended' ? (
      <TriangleAlert className="size-4 text-warning" />
    ) : permission === 'auto' ? (
      <ShieldAlert className="size-4 text-warning" />
    ) : (
      <Shield className="size-4 text-muted-foreground" />
    )

  return (
    <div
      className={
        desktop
          ? '@container flex items-center gap-1 border-t border-border/70 px-1.5 py-1'
          : 'flex items-center gap-0.5'
      }
    >
      {/* Was a hand-rolled popover with no outside-click and no Escape;
          Radix supplies both, plus focus management. */}
      <DropdownMenu open={visible && toolsOpen} onOpenChange={onToolsOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={disabled}
            aria-label="添加图片或语音输入"
            title={desktop ? '添加图片或语音输入' : undefined}
            className={`text-muted-foreground ${desktop ? 'size-7 rounded-md' : 'tap -ml-1.5 rounded-full'} ${
              toolsOpen ? 'bg-secondary text-foreground' : ''
            }`}
          >
            <Plus className={desktop ? 'size-4' : 'size-5'} />
          </Button>
        </DropdownMenuTrigger>
        {/* z-30, not the default z-50: this menu belongs below the full
            screen diff overlay (z-40), same as before the migration. */}
        <DropdownMenuContent side="top" align="start" className="z-30 w-36">
          <DropdownMenuItem disabled={preparing || disabled} onSelect={onPickImage}>
            <ImageIcon className="size-4" />
            图片
          </DropdownMenuItem>
          {speechSupported() && (
            <DropdownMenuItem disabled={disabled} onSelect={onToggleDictation}>
              <Mic className="size-4" />
              语音输入
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Permission mode. The levels that take away a stopping point get a
          warning glyph and colour -- the safe ones are the quiet default and
          should not compete for attention. */}
      <div className="relative shrink-0">
        <span
          className={`pointer-events-none absolute top-1/2 z-10 -translate-y-1/2 ${desktop ? 'left-2' : 'left-1 max-[359px]:left-3.5'}`}
        >
          {permissionGlyph}
        </span>
        <Select
          open={visible && openSelect === 'permission'}
          onOpenChange={(open) => onOpenSelectChange(open ? 'permission' : null)}
          value={permission ?? ''}
          onValueChange={(value) => onPermissionChange(value as PermissionCard)}
        >
          <SelectTrigger
            aria-label="权限"
            title={permission ? PERMISSIONS[permission].label : '选择权限'}
            className={`${triggerClass} ${desktop ? 'w-fit pr-1 pl-6' : 'max-w-24 pr-1 pl-5 max-[359px]:w-11 max-[359px]:px-0'} ${
              permissionWarns ? 'text-warning' : 'text-muted-foreground'
            }`}
          >
            <SelectValue placeholder="选择权限">
              {permission && (
                <span className={desktop ? '' : 'max-[359px]:sr-only'}>{PERMISSIONS[permission].label}</span>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectContent
            position="popper"
            side="top"
            align="start"
            className={desktop ? undefined : '[&_[data-slot=select-item]]:min-h-11'}
          >
            {cards.map((card) => (
              <SelectItem key={card} value={card}>
                {PERMISSIONS[card].label}
              </SelectItem>
            ))}
            {fullAccessUnavailable && (
              <SelectItem value="unattended" disabled>
                {PERMISSIONS.unattended.label}
                <span className="text-xs">当前执行机不可用</span>
              </SelectItem>
            )}
          </SelectContent>
        </Select>
      </div>

      {agent ? (
        <ComposerModelPicker
          key={runnerId}
          provider={agent.id}
          groups={agent.choices}
          visible={visible}
          model={model}
          effort={effort}
          desktop={desktop}
          panel={visible && openSelect !== 'permission' ? openSelect : null}
          disabled={disabled}
          onPanelChange={(panel, open) => onOpenSelectChange(open ? panel : openSelect === panel ? null : openSelect)}
          onModelChange={agent.onModelChange}
          onEffortChange={onEffortChange}
          onRetryModels={onRetryModels}
        />
      ) : (
        <div className="flex-1" />
      )}

      {showStop ? (
        <Button
          type="button"
          size="icon"
          onClick={onStop}
          className={desktop ? 'ml-auto size-7 shrink-0 rounded-md' : 'tap ml-3.5 shrink-0 rounded-full'}
          title={desktop ? '中断当前任务' : undefined}
          aria-label="中断当前任务"
        >
          <Square className="size-3.5 fill-current" />
        </Button>
      ) : (
        <Button
          type="button"
          size="icon"
          onClick={onSend}
          disabled={!canSend}
          className={
            desktop
              ? 'ml-auto size-7 shrink-0 rounded-md disabled:opacity-35'
              : 'tap ml-3.5 shrink-0 rounded-full disabled:opacity-25'
          }
          title={desktop ? (sendStatus ? sendStatus : `${sendLabel} (${sendShortcut})`) : undefined}
          aria-label={sendLabel}
        >
          {sendStatus ? <LoaderCircle className="size-4 motion-safe:animate-spin" /> : <ArrowUp className="size-5" />}
        </Button>
      )}
    </div>
  )
}
