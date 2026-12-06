import type { KeyboardEvent, ReactElement, ReactNode } from 'react'
import { ContextMenu } from 'radix-ui'

export const MENU_ITEM =
  'flex min-h-8 cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-xs outline-none data-[highlighted]:bg-accent data-[disabled]:text-muted-foreground'

export default function WorkbenchContextMenu({
  trigger,
  label,
  container,
  onCloseAutoFocus,
  children,
}: {
  trigger: ReactElement
  label: string
  container: HTMLElement | null
  onCloseAutoFocus?: (event: Event) => void
  children: ReactNode
}) {
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild onKeyDown={openFromKeyboard}>
        {trigger}
      </ContextMenu.Trigger>
      <ContextMenu.Portal container={container}>
        <ContextMenu.Content
          aria-label={label}
          onCloseAutoFocus={onCloseAutoFocus}
          collisionPadding={8}
          className="z-50 min-w-36 rounded-lg border border-border bg-popover p-1 text-foreground shadow-xl"
        >
          {children}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

function openFromKeyboard(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
  event.preventDefault()
  const { left, bottom } = event.currentTarget.getBoundingClientRect()
  event.currentTarget.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left, clientY: bottom }),
  )
}
