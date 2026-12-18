import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  Eye,
  FileCode2,
  GitFork,
  Image as ImageIcon,
  LoaderCircle,
  Mic,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  Square,
  TriangleAlert,
} from 'lucide-react'
import type { AgentInput, ApprovalPolicy, FileFindEntry, SandboxMode } from '@aiveos/protocol'
import { useRunnerApi } from '../lib/api'
import { subscribeComposerInsert } from '../lib/composerBridge'
import { Button } from './ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { isSendKey } from '../lib/composerKeys'
import { MAX_IMAGES, prepareImage, type PreparedImage } from '../lib/image'
import { PERMISSIONS, type PermissionCard } from '../lib/permission'
import { speechSupported, startDictation, type Dictation } from '../lib/speech'
import { useRunnerId } from '../lib/runnerScope'
import { chatDrafts } from '../lib/chatDrafts'
import ComposerModelPicker, { type ComposerModelGroup } from './ComposerModelPicker'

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
  /**
   * Owned by the page, not by this component. It is not a per-render UI
   * preference: it is the session's current permission level, which the page
   * seeds from what the provider says the session is running and keeps for as
   * long as the session is open. Held here, leaving the chat and coming back
   * silently reset it to the safe card — and the next message then ran
   * guarded for a user who had just chosen 完全访问.
   */
  permission?: PermissionCard
  onPermissionChange: (permission: PermissionCard) => void
  /**
   * The cards this session's provider can actually be driven with, from
   * `permissionCardsFor()`. Passed in rather than computed here for the same
   * reason the page supplies the model catalogue. The composer uses the runtime's
   * choices as supplied. 自动判断 is Claude-only, so a Codex session must not
   * be offered it — and the seed value must come from the same list, or the
   * trigger renders empty.
   */
  cards: PermissionCard[]
  fullAccessUnavailable?: boolean
  /**
   * The backend's slash commands for this session, from `commands.updated`.
   *
   * Empty is the normal state for two different reasons — Codex has no such
   * concept, and a Claude session has not published its list until its first
   * turn has started — and both mean the same thing to the user: there is no
   * menu. Nothing here should render a spinner or an error for an empty list.
   */
  commands: string[]
  readOnly?: {
    message?: string
    forking: boolean
    error: string | null
    onRetry: () => void
    onFork: () => void
  }
}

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

const DESKTOP_COMPOSER_FRAME = 'workbench-chat-composer w-full min-w-0 shrink-0 px-4 pb-4 pt-2 lg:px-6'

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
  const [imageError, setImageError] = useState<string | null>(null)
  const [dropping, setDropping] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [dictating, setDictating] = useState(false)
  const [speechError, setSpeechError] = useState<string | null>(null)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [openSelect, setOpenSelect] = useState<'permission' | 'model' | 'quota' | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const [mentionEntries, setMentionEntries] = useState<FileFindEntry[]>([])
  const [mentionIndex, setMentionIndex] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const dictationRef = useRef<Dictation | null>(null)
  const dictationBaseRef = useRef('')
  /** The highlighted row, so the list can be scrolled to follow the arrows. */
  const activeSlashRef = useRef<HTMLButtonElement>(null)

  const canSend = !disabled && !sendDisabled && !sendStatus && (text.trim().length > 0 || images.length > 0)
  const triggerClass = desktop ? DESKTOP_TRIGGER : BARE_TRIGGER
  const sendLabel = sendStatus ? '发送中…' : queueOnSend ? '加入队列' : running ? '追加指令' : '发送'
  const sendShortcut = /Mac/i.test(globalThis.navigator?.platform ?? '') ? '⌘ ↵' : 'Ctrl ↵'

  // The command menu is derived from the text, not held as its own open flag:
  // there is exactly one state where it belongs on screen — a single token that
  // starts with a slash — and deriving it means no code path can leave it open
  // over a message that is no longer a command. A space closes it (the command
  // is named, arguments follow), and so does deleting the slash.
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

  // One button, two jobs. While a turn runs the primary action is "stop", but
  // only until there is something to say: as soon as the box has text the same
  // button steers the running turn instead (which is what send() does mid-turn).
  // Two side-by-side buttons -- a red stop next to a send -- made the row read
  // as two equally likely actions when one of them is almost always the answer.
  const showStop = running && !sendStatus && !canSend

  // Two levels warn, each for its own reason, and they do not share a glyph.
  // 完全访问 removes the sandbox; 自动判断 removes the approval loop and puts
  // nothing on screen in its place (measured: the SDK's `canUseTool` is never
  // called under it). Drawn like the quiet default it would make "the agent
  // stopped asking" invisible, which is the one thing this picker exists to
  // show.
  const permissionWarns = permission === 'unattended' || permission === 'auto'
  const permissionGlyph =
    permission === 'unattended' ? (
      <TriangleAlert className="size-4 text-warning" />
    ) : permission === 'auto' ? (
      <ShieldAlert className="size-4 text-warning" />
    ) : (
      <Shield className="size-4 text-muted-foreground" />
    )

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

  useEffect(() => () => dictationRef.current?.stop(), [])
  useEffect(() => {
    if (visible) return
    setToolsOpen(false)
    setOpenSelect(null)
    dictationRef.current?.stop()
    dictationRef.current = null
    setDictating(false)
  }, [visible])

  // Back to the top whenever the filter changes: keeping the old index would
  // highlight an unrelated command after the first keystroke.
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

  /**
   * Put a command in the box — it is not sent.
   *
   * Tapping a row used to be tempting to wire straight to `send()`, and that
   * would be wrong twice: the CLI's commands take arguments (`/model opus`),
   * and a mis-tap would fire an action with no way to think about it. The text
   * goes in with a trailing space and the user presses send, exactly as if they
   * had typed it — which is also what makes this work at all, since the CLI
   * expands commands from ordinary prompt text (measured: `probe-slash.ts`).
   */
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

  /**
   * Prepare and attach pictures, from the picker, a paste, or a drop.
   *
   * One at a time on purpose: `prepareImage` decodes a full-size photo and
   * re-encodes it on a canvas, and a phone asked to do eight of those at once
   * stalls the whole page — including the thumbnails the user is watching for.
   *
   * The cap is applied here rather than on the server alone so the user learns
   * about the ninth picture while the caption is still being typed. The
   * overflow is *reported*, never silent: a message quietly sent with fewer
   * pictures than the user attached is the one outcome worse than an error.
   */
  async function addImages(files: Iterable<File>): Promise<void> {
    const incoming = [...files].filter((file) => file.type.startsWith('image/'))
    if (incoming.length === 0) return
    setPreparing(true)
    setImageError(null)
    // Counted locally rather than re-read from state: the loop awaits, and the
    // array this handler closed over is not the one that will be current by the
    // second picture.
    const room = Math.max(0, MAX_IMAGES - images.length)
    const accepted = incoming.slice(0, room)
    let failure: string | null = null
    try {
      for (const file of accepted) {
        try {
          const ready = await prepareImage(file)
          setImages((current) => [...current, ready])
        } catch (err) {
          failure = (err as Error).message
        }
      }
      // Set last, so it is the message the user is left with: "that picture was
      // unreadable" is less important than "eight is the limit" when both are
      // true, because only the second one is about the message they are writing.
      if (accepted.length < incoming.length) failure = `最多只能发 ${MAX_IMAGES} 张图片`
      setImageError(failure)
      setToolsOpen(false)
    } finally {
      setPreparing(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  function toggleDictation() {
    if (dictating) {
      stopDictation()
      return
    }
    setSpeechError(null)
    setToolsOpen(false)
    dictationBaseRef.current = text ? `${text.trimEnd()} ` : ''
    setDictating(true)
    dictationRef.current = startDictation(
      (transcript, isFinal) => {
        setText(dictationBaseRef.current + transcript)
        if (isFinal) dictationBaseRef.current += transcript
      },
      (message) => {
        setSpeechError(message)
        setDictating(false)
        dictationRef.current = null
      },
    )
  }

  function stopDictation() {
    dictationRef.current?.stop()
    dictationRef.current = null
    setDictating(false)
  }

  if (readOnly) {
    if (desktop) {
      return (
        <div className={DESKTOP_COMPOSER_FRAME}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card px-3 py-2">
            <Eye aria-hidden="true" className="size-4 shrink-0 text-warning" />
            <div className="min-w-32 flex-1 text-xs text-muted-foreground">
              {readOnly.message ?? '此会话正由另一客户端使用。'}
              {readOnly.error && (
                <p role="alert" className="mt-1 text-destructive">
                  {readOnly.error}
                </p>
              )}
            </div>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
              <Button type="button" variant="ghost" size="xs" onClick={readOnly.onRetry} disabled={readOnly.forking}>
                <RefreshCw /> 重试连接
              </Button>
              <Button type="button" variant="secondary" size="xs" onClick={readOnly.onFork} disabled={readOnly.forking}>
                <GitFork /> {readOnly.forking ? '正在创建…' : '创建副本继续'}
              </Button>
            </div>
          </div>
        </div>
      )
    }
    return (
      <div className="safe-bottom shrink-0 px-3 pt-1">
        <div className="rounded-2xl border border-border bg-card p-1.5">
          <div className="min-h-[38px] px-2 py-1.5 text-[16px] leading-relaxed text-muted-foreground">
            {readOnly.message ?? '会话正在电脑端使用，当前仅可查看'}
          </div>
          {readOnly.error && <div className="px-2 pb-1 text-[11px] text-destructive">{readOnly.error}</div>}
          <div className="flex items-center gap-1">
            <span className="tap -ml-1.5 rounded-full text-warning" aria-hidden="true">
              <Eye className="size-5" />
            </span>
            <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">只读查看</span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={readOnly.onRetry}
              disabled={readOnly.forking}
              className="tap shrink-0 rounded-full text-muted-foreground"
              aria-label="重新尝试打开会话"
              title="重新尝试打开会话"
            >
              <RefreshCw className="size-4.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={readOnly.onFork}
              disabled={readOnly.forking}
              className="tap shrink-0 rounded-full text-muted-foreground"
              aria-label="创建会话副本"
              title="创建副本继续"
            >
              <GitFork className="size-4.5" />
              {readOnly.forking ? '正在创建…' : '创建副本继续'}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  // One rounded box holds the whole composer: the input on top, one row of
  // controls underneath. The controls are deliberately borderless -- as three
  // bordered <select> boxes in a row above the input they read as a form, and
  // the two rows pushed the transcript up by another 40px. Only the box itself
  // is drawn; everything inside is text on the surface, like the reference.
  return (
    <div className={desktop ? DESKTOP_COMPOSER_FRAME : 'safe-bottom shrink-0 px-3 pt-1'}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drag-and-drop target; keyboard users attach files through the picker */}
      {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: drag-and-drop target; keyboard users attach files through the picker */}
      <div
        className={`border bg-card ${desktop ? 'rounded-xl shadow-sm transition-colors focus-within:border-primary/60' : 'rounded-2xl p-1.5'} ${dropping ? 'border-primary border-dashed' : 'border-border'}`}
        // Both handlers are needed: `dragover` is what marks this element as a
        // drop target, and without it the browser refuses the drop outright —
        // `onDrop` alone never fires. Desktop-only in practice, which is
        // exactly why it is worth having: dragging a screenshot in is the one
        // way to attach a picture that does not go through the phone's picker.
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

        {images.length > 0 && (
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
                  onClick={() => setImages((current) => current.filter((_, i) => i !== index))}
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
        )}

        {(imageError || speechError) && (
          <div className={`pt-1 text-xs text-destructive ${desktop ? 'px-3' : 'px-1.5'}`}>
            {imageError ?? speechError}
          </div>
        )}

        {/* In flow above the textarea, not an overlay: the box grows and the
            transcript gives up the space, so the list can never cover the line
            being typed or the send button. */}
        {slashOpen && (
          <div className={`scroll-y mb-1 max-h-[38dvh] border-b border-border pb-1 ${desktop ? 'px-1 py-1' : ''}`}>
            {slashMatches.map((command, i) => (
              <button
                key={command}
                ref={i === slashIndex ? activeSlashRef : undefined}
                type="button"
                // Keeps the phone's keyboard up: without it, tapping a row
                // blurs the textarea first and the menu closes under the finger.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertCommand(command)}
                className={`flex w-full items-center rounded-lg px-2 text-left font-mono ${desktop ? 'py-1.5 text-xs' : 'py-2 text-[13px]'} ${
                  i === slashIndex ? 'bg-secondary text-foreground' : 'text-muted-foreground'
                }`}
              >
                /{command}
              </button>
            ))}
          </div>
        )}

        {mentionOpen && (
          <div className={`scroll-y mb-1 max-h-[36dvh] border-b border-border pb-1 ${desktop ? 'px-1 py-1' : ''}`}>
            {mentionEntries.map((entry, i) => (
              <button
                key={entry.path}
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertMention(entry)}
                className={`flex w-full items-center gap-2 rounded-lg px-2 text-left font-mono ${desktop ? 'py-1.5 text-xs' : 'py-2 text-[13px]'} ${
                  i === mentionIndex ? 'bg-secondary text-foreground' : 'text-muted-foreground'
                }`}
              >
                <FileCode2 aria-hidden="true" className="size-3.5 shrink-0 text-primary/80" />
                <span className="truncate">{entry.relativePath}</span>
              </button>
            ))}
          </div>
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
          // Screenshots arrive on the clipboard as a file and nothing else —
          // there is no text form to lose, so the default insertion is
          // suppressed. When a paste carries both (a picture copied off a web
          // page), the browser offers it as a file here too and an <img> tag is
          // not something this box can use anyway.
          onPaste={(event) => {
            const files = [...(event.clipboardData?.files ?? [])]
            if (files.length === 0) return
            event.preventDefault()
            void addImages(files)
          }}
          onKeyDown={(event) => {
            // Enter belongs to the candidate list while an IME is composing;
            // sending here swallows the character the user is still choosing.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (agent && (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'm') {
              event.preventDefault()
              setOpenSelect('model')
              return
            }
            // With the menu up, the arrows pick a command and Enter takes it —
            // the opposite of what the keys do otherwise, which is the
            // convention everywhere else and what makes this usable without a
            // touch screen.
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
            // Enter types a newline on every device; Ctrl/Cmd+Enter and the
            // send button are the ways out. See lib/composerKeys.ts.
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
          // 16px, not 15px: below 16px iOS Safari zooms the viewport when the
          // field takes focus (the rule at the top of styles.css).
          className={`scroll-y max-h-[140px] w-full resize-none bg-transparent leading-relaxed text-foreground outline-none placeholder:text-muted-foreground ${desktop ? 'block min-h-13 px-3 py-3 text-sm' : 'min-h-[38px] px-2 py-1.5 text-[16px]'}`}
        />

        {sendStatus && (
          <div role="status" className={`pb-1 text-xs text-muted-foreground ${desktop ? 'px-3' : 'px-2'}`}>
            {sendStatus}
          </div>
        )}

        <div
          className={
            desktop
              ? 'flex flex-wrap items-center gap-1 border-t border-border/70 px-1.5 py-1'
              : 'flex items-center gap-0.5'
          }
        >
          {/* Was a hand-rolled popover with no outside-click and no Escape;
              Radix supplies both, plus focus management. */}
          <DropdownMenu open={visible && toolsOpen} onOpenChange={setToolsOpen}>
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
              <DropdownMenuItem disabled={preparing || disabled} onSelect={() => fileRef.current?.click()}>
                <ImageIcon className="size-4" />
                图片
              </DropdownMenuItem>
              {speechSupported() && (
                <DropdownMenuItem disabled={disabled} onSelect={toggleDictation}>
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
              onOpenChange={(open) => setOpenSelect(open ? 'permission' : null)}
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
              onPanelChange={(panel, open) =>
                setOpenSelect((previous) => (open ? panel : previous === panel ? null : previous))
              }
              onModelChange={agent.onModelChange}
              onEffortChange={onEffortChange}
              onRetryModels={onRetryModels}
            />
          ) : (
            <div className="flex-1" />
          )}

          {/* Both buttons keep `variant="default"` on purpose -- see the note
              above `showStop`. `.tap` is what holds them at 44px: the size-9
              from `size="icon"` loses to min-width/min-height in the box model.
              `active:bg-white` went away with the migration because --primary
              is now oklch(0.922), which is close enough to white that the flash
              was no longer visible; `.tap`'s scale supplies the press feedback.
              `title` was dropped too -- tooltips do not exist on touch. */}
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
              onClick={send}
              disabled={!canSend}
              className={
                desktop
                  ? 'ml-auto size-7 shrink-0 rounded-md disabled:opacity-35'
                  : 'tap ml-3.5 shrink-0 rounded-full disabled:opacity-25'
              }
              title={desktop ? (sendStatus ? sendStatus : `${sendLabel} (${sendShortcut})`) : undefined}
              aria-label={sendLabel}
            >
              {sendStatus ? (
                <LoaderCircle className="size-4 motion-safe:animate-spin" />
              ) : (
                <ArrowUp className="size-5" />
              )}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
})

export default Composer
