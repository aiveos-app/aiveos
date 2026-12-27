import type { AgentItem, PlanStep } from '@aiveos/protocol'
import { Dialog } from 'radix-ui'
import { X } from 'lucide-react'
import type { FileRef } from '../lib/fileLink'
import ArtifactPane from './ArtifactPane'

export default function ArtifactReviewDialog({
  threadId,
  artifactId,
  runnerId,
  cwd,
  title,
  items,
  plan,
  onOpenFile,
  onClose,
}: {
  threadId: string
  artifactId: string
  runnerId?: string
  cwd?: string
  title?: string
  items?: AgentItem[]
  plan?: PlanStep[]
  onOpenFile?: (ref: FileRef) => void
  onClose: () => void
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex min-h-0 flex-col bg-background text-foreground safe-top safe-bottom"
        >
          <header className="flex shrink-0 items-center justify-between border-b border-border px-3 py-1">
            <Dialog.Title className="min-w-0 flex-1 truncate text-sm font-medium">
              {title || '交付物与计划审阅'}
            </Dialog.Title>
            <Dialog.Close aria-label="关闭审阅面板" className="grid size-11 place-items-center">
              <X className="size-5" />
            </Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-hidden">
            <ArtifactPane
              threadId={threadId}
              artifactId={artifactId}
              runnerId={runnerId}
              cwd={cwd}
              fallbackTitle={title}
              desktop={false}
              overrideItems={items}
              overridePlan={plan}
              onOpenFile={onOpenFile}
              onApproved={onClose}
            />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
