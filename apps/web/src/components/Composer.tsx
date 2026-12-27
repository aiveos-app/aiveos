import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentInput, ApprovalPolicy, FileFindEntry, SandboxMode } from '@aiveos/protocol'
import { useRunnerApi } from '../lib/api'
import { subscribeComposerInsert } from '../lib/composerBridge'
import { isSendKey } from '../lib/composerKeys'
import { MAX_IMAGES, type PreparedImage } from '../lib/image'
import { PERMISSIONS, type PermissionCard } from '../lib/permission'
import { useRunnerId } from '../lib/runnerScope'
import { chatDrafts } from '../lib/chatDrafts'
import type { ComposerModelGroup, ModelPickerPanel } from './ComposerModelPicker'
import { ComposerReadOnly, DESKTOP_COMPOSER_FRAME, type ComposerReadOnlyConfig } from './composer/ComposerReadOnly'
import {
  ComposerImageAttachments,
  ComposerMentionMenu,
  ComposerSlashMenu,
  ComposerToolbar,
} from './composer/ComposerControls'
import { useComposerMedia } from './composer/useComposerMedia'

export interface TurnOptions {
  approvalPolicy?: ApprovalPolicy
  sandbox?: SandboxMode
  effort?: string
}

interface Props {
  onSend: (input: AgentInput[], opts?: TurnOptions) => Promise<boolean>
  onStop: () => void
  running: boolean
  sendStatus?: string
  disabled?: boolean
  sessionId?: string
  cwd?: string
  visible?: boolean
  desktopSessionId?: string
  agent?: { id: string; choices: ComposerModelGroup[]; onModelChange: (provider: string, model: string) => void }
  queueOnSend?: boolean
  sendDisabled?: boolean
  model: string
  effort: string
  onRetryModels?: () => void
  onEffortChange: (effort: string) => void
  permission?: PermissionCard
  onPermissionChange: (permission: PermissionCard) => void
  cards: PermissionCard[]
  fullAccessUnavailable?: boolean
  commands: string[]
  readOnly?: ComposerReadOnlyConfig
}

const Composer = memo(function Composer({
  onSend,
  onStop,
  running,
  sendStatus,
  disabled,
  sessionId,
  cwd,
  visible = true,
  desktopSessionId,
  agent,
  queueOnSend,
  sendDisabled,
  model,
  effort,
  onRetryModels,
  onEffortChange,
  permission,
  onPermissionChange,
  cards,
  fullAccessUnavailable,
  commands,
  readOnly,
}: Props) {
  const runnerId = useRunnerId()
  const api = useRunnerApi()
  const desktop = Boolean(desktopSessionId)
  const threadId = sessionId ?? desktopSessionId
  const draftId = threadId ? JSON.stringify([runnerId, threadId]) : undefined
  const [text, setText] = useState(() => (draftId ? (chatDrafts.get(draftId)?.text ?? '') : ''))
  const [cursor, setCursor] = useState(0)
  const [images, setImages] = useState<PreparedImage[]>(() => (draftId ? (chatDrafts.get(draftId)?.images ?? []) : []))
  const [toolsOpen, setToolsOpen] = useState(false)
  const [openSelect, setOpenSelect] = useState<'permission' | ModelPickerPanel | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const [mentionEntries, setMentionEntries] = useState<FileFindEntry[]>([])
  const [mentionIndex, setMentionIndex] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const activeSlashRef = useRef<HTMLButtonElement>(null)
  const {
    fileRef,
    imageError,
    speechError,
    dropping,
    setDropping,
    preparing,
    addImages,
    toggleDictation,
    stopDictation,
  } = useComposerMedia({ text, setText, images, setImages, visible, setToolsOpen, setOpenSelect })

  const canSend = !disabled && !sendDisabled && !sendStatus && (text.trim().length > 0 || images.length > 0)
  const sendLabel = sendStatus ? '发送中…' : queueOnSend ? '加入队列' : running ? '追加指令' : '发送'
  const sendShortcut = /Mac/i.test(globalThis.navigator?.platform ?? '') ? '⌘ ↵' : 'Ctrl ↵'

  const slashQuery = /^\/[^\s]*$/.test(text) ? text.slice(1) : null
  const slashMatches =
    slashQuery === null || disabled ? [] : commands.filter((command) => command.startsWith(slashQuery))
  const slashOpen = slashMatches.length > 0

  const mentionMatch = (() => {
    if (!cwd || disabled || slashOpen || mentionDismissed) return null
    const before = text.slice(0, cursor)
    const m = /(?:^|\s)@([^\s@]*)$/.exec(before)
    if (!m) return null
    const atIndex = before.length - m[1].length - 1
    return { query: m[1], start: atIndex, end: cursor }
  })()
  const mentionQuery = mentionMatch?.query ?? null
  const mentionOpen = mentionMatch !== null && mentionEntries.length > 0
  const showStop = running && !sendStatus && !canSend

  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!visible || !el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [text, visible, readOnly])

  useEffect(() => {
    if (!draftId) return
    chatDrafts.delete(draftId)
    if (!text && images.length === 0) return
    chatDrafts.set(draftId, { text, images })
  }, [draftId, images, text])

  useEffect(() => setSlashIndex(0), [slashQuery])
  useEffect(() => {
    if (visible) activeSlashRef.current?.scrollIntoView({ block: 'nearest' })
  }, [slashIndex, visible])

  useEffect(() => {
    if (!cwd || mentionQuery === null) {
      setMentionEntries([])
      return
    }
    setMentionIndex(0)
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void api
        .findFiles(cwd, mentionQuery, 15, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) setMentionEntries(res.data)
        })
        .catch(() => {
          if (!controller.signal.aborted) setMentionEntries([])
        })
    }, 150)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [api, cwd, mentionQuery])

  useEffect(() => {
    return subscribeComposerInsert((payload) => {
      if (!visible || readOnly || disabled) return false
      if (payload.runnerId !== undefined && payload.runnerId !== runnerId) return false
      if (payload.threadId && payload.threadId !== threadId) return false
      if (payload.cwd && payload.cwd !== cwd) return false
      if (payload.images?.length) {
        if (preparing || images.length + payload.images.length > MAX_IMAGES) return false
        setImages((current) => [...current, ...(payload.images ?? [])])
      }
      if (threadId) payload.onInsert?.(threadId)
      if (payload.send && !payload.images?.length && !sendDisabled && !sendStatus && permission) {
        const selectedPermission = PERMISSIONS[permission]
        void onSend([{ type: 'text', text: payload.text }], {
          approvalPolicy: selectedPermission.approvalPolicy,
          sandbox: selectedPermission.sandbox,
          effort: effort || undefined,
        })
        return true
      }
      setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${payload.text}` : payload.text))
      window.setTimeout(() => textareaRef.current?.focus(), 0)
      return true
    })
  }, [
    disabled,
    effort,
    onSend,
    permission,
    readOnly,
    sendDisabled,
    sendStatus,
    visible,
    runnerId,
    threadId,
    cwd,
    preparing,
    images.length,
  ])

  function insertMention(entry: FileFindEntry) {
    if (!mentionMatch) return
    const nextText = `${text.slice(0, mentionMatch.start)}@${entry.relativePath} ${text.slice(mentionMatch.end)}`
    const nextCursor = mentionMatch.start + entry.relativePath.length + 2
    setText(nextText)
    setCursor(nextCursor)
    setMentionEntries([])
    window.setTimeout(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(nextCursor, nextCursor)
    }, 0)
  }

  function insertCommand(name: string) {
    setText(`/${name} `)
    textareaRef.current?.focus()
  }

  async function send() {
    if (!canSend || !permission) return
    const input: AgentInput[] = images.map(({ dataUrl }) => ({ type: 'image' as const, url: dataUrl }))
    if (text.trim()) input.push({ type: 'text', text: text.trim() })

    const selectedPermission = PERMISSIONS[permission]
    setToolsOpen(false)
    stopDictation()
    const sent = await onSend(input, {
      approvalPolicy: selectedPermission.approvalPolicy,
      sandbox: selectedPermission.sandbox,
      effort: effort || undefined,
    })
    if (!sent) return
    if (draftId) {
      const stored = chatDrafts.get(draftId)
      if (stored?.text === text && stored.images === images) chatDrafts.delete(draftId)
    }
    setText((current) => (current === text ? '' : current))
    if (images.length > 0) setImages((current) => current.filter((image) => !images.includes(image)))
  }

  if (readOnly) return <ComposerReadOnly readOnly={readOnly} desktop={desktop} />

  return (
    <div className={desktop ? DESKTOP_COMPOSER_FRAME : 'safe-bottom shrink-0 px-3 pt-1'}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drag-and-drop target; keyboard users attach files through the picker */}
      {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: drag-and-drop target; keyboard users attach files through the picker */}
      <div
        className={`border bg-card ${desktop ? 'rounded-xl shadow-sm transition-colors focus-within:border-primary/60' : 'rounded-2xl p-1.5'} ${dropping ? 'border-primary border-dashed' : 'border-border'}`}
        onDragOver={(event) => {
          event.preventDefault()
          setDropping(true)
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(event) => {
          setDropping(false)
          const files = [...(event.dataTransfer?.files ?? [])]
          if (files.length === 0) return
          event.preventDefault()
          void addImages(files)
        }}
      >
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(event) => void addImages(event.target.files ?? [])}
        />

        <ComposerImageAttachments
          images={images}
          desktop={desktop}
          onRemove={(index) => setImages((current) => current.filter((_, i) => i !== index))}
        />

        {(imageError || speechError) && (
          <div className={`pt-1 text-xs text-destructive ${desktop ? 'px-3' : 'px-1.5'}`}>
            {imageError ?? speechError}
          </div>
        )}

        {slashOpen && (
          <ComposerSlashMenu
            matches={slashMatches}
            activeIndex={slashIndex}
            activeRef={activeSlashRef}
            desktop={desktop}
            onSelect={insertCommand}
          />
        )}

        {mentionOpen && (
          <ComposerMentionMenu
            entries={mentionEntries}
            activeIndex={mentionIndex}
            desktop={desktop}
            onSelect={insertMention}
          />
        )}

        <textarea
          ref={textareaRef}
          data-workbench-composer={desktop ? '' : undefined}
          aria-label="输入任务"
          aria-keyshortcuts={desktop ? 'Control+Enter Meta+Enter' : undefined}
          rows={1}
          value={text}
          disabled={disabled}
          onChange={(event) => {
            setMentionDismissed(false)
            setText(event.target.value)
            setCursor(event.target.selectionStart ?? event.target.value.length)
          }}
          onClick={(event) => setCursor(event.currentTarget.selectionStart ?? text.length)}
          onKeyUp={(event) => setCursor(event.currentTarget.selectionStart ?? text.length)}
          onPaste={(event) => {
            const files = [...(event.clipboardData?.files ?? [])]
            if (files.length === 0) return
            event.preventDefault()
            void addImages(files)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (agent && (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'm') {
              event.preventDefault()
              setOpenSelect('model')
              return
            }
            if (mentionOpen) {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setMentionIndex((i) => Math.min(i + 1, mentionEntries.length - 1))
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setMentionIndex((i) => Math.max(i - 1, 0))
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setMentionDismissed(true)
                return
              }
              if (
                (event.key === 'Enter' || event.key === 'Tab') &&
                !event.shiftKey &&
                (!desktop || !isSendKey(event.nativeEvent))
              ) {
                event.preventDefault()
                insertMention(mentionEntries[mentionIndex])
                return
              }
            }
            if (slashOpen) {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setSlashIndex((i) => Math.min(i + 1, slashMatches.length - 1))
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setSlashIndex((i) => Math.max(i - 1, 0))
                return
              }
              if (event.key === 'Enter' && !event.shiftKey && (!desktop || !isSendKey(event.nativeEvent))) {
                event.preventDefault()
                insertCommand(slashMatches[slashIndex])
                return
              }
            }
            if (isSendKey(event.nativeEvent)) {
              event.preventDefault()
              send()
            }
          }}
          placeholder={
            queueOnSend
              ? '给下一轮代理下达任务…'
              : running
                ? desktop
                  ? '追加指令…'
                  : '追加指令（输入当前任务）…'
                : '给代理下达任务…'
          }
          className={`scroll-y max-h-[140px] w-full resize-none bg-transparent leading-relaxed text-foreground outline-none placeholder:text-muted-foreground ${desktop ? 'block min-h-13 px-3 py-3 text-sm' : 'min-h-[38px] px-2 py-1.5 text-[16px]'}`}
        />

        {sendStatus && (
          <div role="status" className={`pb-1 text-xs text-muted-foreground ${desktop ? 'px-3' : 'px-2'}`}>
            {sendStatus}
          </div>
        )}

        <ComposerToolbar
          desktop={desktop}
          visible={visible}
          disabled={disabled}
          preparing={preparing}
          toolsOpen={toolsOpen}
          onToolsOpenChange={setToolsOpen}
          onPickImage={() => fileRef.current?.click()}
          onToggleDictation={toggleDictation}
          openSelect={openSelect}
          onOpenSelectChange={setOpenSelect}
          permission={permission}
          onPermissionChange={onPermissionChange}
          cards={cards}
          fullAccessUnavailable={fullAccessUnavailable}
          runnerId={runnerId}
          agent={agent}
          model={model}
          effort={effort}
          onEffortChange={onEffortChange}
          onRetryModels={onRetryModels}
          showStop={showStop}
          canSend={canSend}
          sendStatus={sendStatus}
          sendLabel={sendLabel}
          sendShortcut={sendShortcut}
          onStop={onStop}
          onSend={send}
        />
      </div>
    </div>
  )
})

export default Composer
