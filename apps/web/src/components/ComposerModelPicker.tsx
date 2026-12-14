import type { ModelInfo, ProviderStatus } from '@aiveos/protocol'
import { ChevronDown, ChevronRight, LoaderCircle, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import ProviderIcon from './ProviderIcon'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

export const EFFORT_LABELS: Record<string, string> = {
  default: '默认',
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
  ultra: '超高',
}

export type ComposerModelCatalog = {
  models: ModelInfo[]
  status?: 'loading' | 'unavailable'
  error?: string
}

export type ComposerModelGroup = Pick<ProviderStatus, 'id' | 'displayName' | 'available' | 'authenticated'> &
  ComposerModelCatalog

export function modelDisplayName(model: ModelInfo, models: ModelInfo[]): string {
  const name = model.displayName || model.id
  const duplicate = models.some((other) => other.id !== model.id && (other.displayName || other.id) === name)
  return duplicate ? `${name} · ${model.id}` : name
}

interface Props {
  provider: string
  groups: ComposerModelGroup[]
  model: string
  effort: string
  desktop: boolean
  open: boolean
  disabled?: boolean
  onOpenChange: (open: boolean) => void
  onModelChange: (provider: string, model: string) => void
  onEffortChange: (effort: string) => void
  onRetryModels?: () => void
}

export default function ComposerModelPicker({
  provider,
  groups,
  model,
  effort,
  desktop,
  open,
  disabled,
  onOpenChange,
  onModelChange,
  onEffortChange,
  onRetryModels,
}: Props) {
  const [expandedProvider, setExpandedProvider] = useState<string | null>(provider)
  const current = groups.find((group) => group.id === provider)
  const selected = current?.models.find((item) => item.id === model)
  const label = selected ? modelDisplayName(selected, current?.models ?? []) : model || '默认模型'
  const efforts = selected?.efforts ?? []
  const activeEffort = efforts.includes(effort) ? effort : ''
  const effortLabel = activeEffort ? (EFFORT_LABELS[activeEffort] ?? activeEffort) : '自动'
  const optionHeight = desktop ? '' : 'min-h-11'

  return (
    <div className={`flex min-w-0 flex-1 ${desktop ? 'justify-start' : 'justify-end'}`}>
      <DropdownMenu
        open={open}
        onOpenChange={(nextOpen) => {
          if (nextOpen) setExpandedProvider(provider)
          onOpenChange(nextOpen)
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={`代理、模型与思考强度，${current?.displayName ?? provider}，${label}，${effortLabel}`}
            title={`${current?.displayName ?? provider} · ${label} · ${effortLabel}`}
            className={`max-w-full min-w-0 shrink justify-end gap-1.5 px-2 text-foreground/90 ${desktop ? 'h-7 max-w-64 rounded-md text-xs' : 'h-11 rounded-lg text-[13px]'}`}
          >
            <ProviderIcon provider={provider} />
            <span className="min-w-0 truncate">{label}</span>
            <span className="shrink-0 text-muted-foreground">{effortLabel}</span>
            <ChevronDown className="size-3 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" collisionPadding={8} className="w-72 max-w-[calc(100vw-1rem)]">
          <DropdownMenuRadioGroup aria-label="模型" value={JSON.stringify([provider, model])}>
            {groups.map((group, index) => {
              const usable = group.available && group.authenticated !== false
              const expanded = expandedProvider === group.id
              const options = expanded ? [{ id: '', displayName: '默认模型' }, ...group.models] : []
              if (expanded && provider === group.id && model && !group.models.some(({ id }) => id === model)) {
                options.splice(1, 0, { id: model, displayName: model })
              }
              return (
                <DropdownMenuGroup key={group.id} aria-label={group.displayName}>
                  {index > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuItem
                    aria-expanded={expanded}
                    className={`font-medium ${optionHeight}`}
                    onSelect={(event) => {
                      event.preventDefault()
                      setExpandedProvider((previous) => (previous === group.id ? null : group.id))
                    }}
                  >
                    <ProviderIcon provider={group.id} />
                    <span className="min-w-0 flex-1 truncate">{group.displayName}</span>
                    <ChevronRight className={`size-4 text-muted-foreground ${expanded ? 'rotate-90' : ''}`} />
                  </DropdownMenuItem>
                  {expanded && (
                    <div className="max-h-48 overflow-y-auto overscroll-contain">
                      {options.map((option) => {
                        const name = modelDisplayName(option, group.models)
                        return (
                          <DropdownMenuRadioItem
                            key={option.id}
                            value={JSON.stringify([group.id, option.id])}
                            disabled={!usable}
                            aria-label={`${group.displayName} · ${name}`}
                            className={`pl-4 pr-7 [&>span:first-child]:right-2 [&>span:first-child]:left-auto ${optionHeight}`}
                            onSelect={() => {
                              if (group.id !== provider || option.id !== model || !option.id) {
                                onModelChange(group.id, option.id)
                              }
                            }}
                          >
                            <ProviderIcon provider={group.id} />
                            <span className="min-w-0 truncate">{name}</span>
                          </DropdownMenuRadioItem>
                        )
                      })}
                      {usable && group.status === 'loading' && (
                        <div
                          role="status"
                          className="flex items-center gap-2 px-4 py-1.5 text-xs text-muted-foreground"
                        >
                          <LoaderCircle className="size-3 motion-safe:animate-spin" />
                          正在加载模型
                        </div>
                      )}
                      {usable && group.status === 'unavailable' && (
                        <>
                          {group.error && (
                            <p role="status" className="px-4 py-1.5 text-xs text-muted-foreground">
                              {group.error}
                            </p>
                          )}
                          <DropdownMenuItem
                            className={`pl-4 ${optionHeight}`}
                            aria-label={`重新获取 ${group.displayName} 模型`}
                            onSelect={(event) => {
                              event.preventDefault()
                              onRetryModels?.()
                            }}
                          >
                            <RefreshCw className="size-3.5" />
                            重新获取模型
                          </DropdownMenuItem>
                        </>
                      )}
                    </div>
                  )}
                </DropdownMenuGroup>
              )
            })}
          </DropdownMenuRadioGroup>
          {efforts.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuSub>
                <DropdownMenuSubTrigger className={optionHeight} aria-label="思考强度">
                  <span className="flex-1">思考强度</span>
                  <span className="text-muted-foreground">{effortLabel}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto">
                  <DropdownMenuRadioGroup value={activeEffort} onValueChange={onEffortChange}>
                    <DropdownMenuRadioItem value="" className={optionHeight}>
                      自动
                    </DropdownMenuRadioItem>
                    {efforts.map((value) => (
                      <DropdownMenuRadioItem key={value} value={value} className={optionHeight}>
                        {EFFORT_LABELS[value] ?? value}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
