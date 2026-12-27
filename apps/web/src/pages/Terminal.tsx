import { FolderOpen, Keyboard, Terminal as TerminalIcon, RotateCcw } from 'lucide-react'
import ToolbarRow from '../components/ToolbarRow'
import RunnerSelector from '../components/RunnerSelector'
import Sheet from '../components/Sheet'
import DirectoryPickerSheet from '../components/DirectoryPickerSheet'
import { Button } from '../components/ui/button'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { findPreviewLink, previewAddress, previewTarget, openMobilePreview, rememberService } from '../lib/preview'
import { useWorkbenchStore } from '../lib/workbench'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { useWorkspaceStore } from '../lib/workspace'
import { openRunnerSocket, workbenchRuntime, type RunnerSocket } from '../lib/runtime'
import { useRunnerId } from '../lib/runnerScope'
import { terminalSessionKey } from '../lib/terminalSession'

type ServerMessage =
  | { type: 'ready'; id: string; shell: string; cwd: string; attached: boolean; pid?: number }
  | { type: 'snapshot'; data: string }
  | { type: 'output'; data: string }
  | { type: 'exit'; exitCode: number }
  | { type: 'error'; message: string }
  | { type: 'pong' }

type Status = 'connecting' | 'open' | 'exited' | 'error'

/** Reconnect attempts before giving up and showing the retry screen. */
const MAX_ATTEMPTS = 5
const MAX_BACKOFF = 8_000

/** Control codes for the keys a phone keyboard simply does not have. */
const KEYS: { label: string; seq: string }[] = [
  { label: 'Esc', seq: '\x1b' },
  { label: 'Tab', seq: '\t' },
  { label: 'Ctrl+C', seq: '\x03' },
  { label: '↑', seq: '\x1b[A' },
  { label: '↓', seq: '\x1b[B' },
  { label: '←', seq: '\x1b[D' },
  { label: '→', seq: '\x1b[C' },
  { label: 'Ctrl+D', seq: '\x04' },
  { label: 'Ctrl+Z', seq: '\x1a' },
  { label: '|', seq: '|' },
  { label: '~', seq: '~' },
  { label: '/', seq: '/' },
]

export interface TerminalPageProps {
  terminalKey?: string
  initialCwd?: string
  initialShell?: string
  embedded?: boolean
  visible?: boolean
  inputEnabled?: boolean
  touchControls?: boolean
  autoFocus?: boolean
  onStatusChange?: (status: Status, label: string, cwd: string, shell: string, pid?: number) => void
}

export default function TerminalPage({
  terminalKey,
  initialCwd,
  initialShell,
  embedded = false,
  visible = true,
  inputEnabled = true,
  touchControls = !embedded,
  autoFocus = true,
  onStatusChange,
}: TerminalPageProps = {}) {
  const runnerId = useRunnerId()
  const [preview, setPreview] = useState<string>()
  const previewTab = useWorkbenchStore((s) => s.openPreviewTab)
  const storageKey = terminalSessionKey(runnerId, terminalKey)
  const defaultCwd = useWorkspaceStore((state) => state.defaultCwd)
  const projects = useWorkspaceStore((state) => state.projects)
  const workspaceLoaded = useWorkspaceStore((state) => state.loaded)
  const [selectedDirectory, setSelectedDirectory] = useState<{ runnerId: string; path: string }>()
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const launchCwd = useRef(initialCwd)
  if (embedded && !launchCwd.current) launchCwd.current = initialCwd || defaultCwd
  const reportedCwd = useRef('')
  const requestedCwd = embedded
    ? launchCwd.current || defaultCwd
    : selectedDirectory?.runnerId === runnerId
      ? selectedDirectory.path
      : defaultCwd
  const canConnect = Boolean(requestedCwd) && Boolean(workspaceLoaded || initialCwd)
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const socketRef = useRef<RunnerSocket | null>(null)
  const readySocketRef = useRef<RunnerSocket | null>(null)
  /** The shell this tab is attached to; updated by every `ready`. */
  const idRef = useRef<string | null>(null)
  /**
   * Read inside the xterm callback, which is registered once.
   *
   * The socket is opened from the size *at open time*, not from live state, or
   * every rotation would tear the socket down and reattach. Later changes go
   * out as `resize` messages instead.
   */
  const sizeRef = useRef({ cols: 0, rows: 0 })
  const ctrlArmedRef = useRef(false)
  const attemptRef = useRef(0)
  const retryRef = useRef<number | undefined>(undefined)
  /** Set when the shell itself ended, so its close is not treated as a drop. */
  const exitedRef = useRef(false)

  const [status, setStatus] = useState<Status>('connecting')
  const statusRef = useRef<Status>('connecting')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [shell, setShell] = useState('')
  const [pid, setPid] = useState<number>()
  const [cwd, setCwd] = useState('')
  const [ctrlArmed, setCtrlArmed] = useState(false)
  /** Flips once the first fit has produced a real geometry. */
  const [sized, setSized] = useState(false)
  const [generation, setGeneration] = useState(0)
  const [moreKeys, setMoreKeys] = useState(false)
  const [confirmRestart, setConfirmRestart] = useState(false)
  const inputAllowed = visible && inputEnabled
  const acceptingInput = inputAllowed && status === 'open'
  const inputAllowedRef = useRef(inputAllowed)
  const autoFocusRef = useRef(autoFocus)
  autoFocusRef.current = autoFocus

  useLayoutEffect(() => {
    inputAllowedRef.current = inputAllowed
    if (termRef.current) termRef.current.options.disableStdin = !acceptingInput
  }, [inputAllowed, acceptingInput])

  const changeStatus = useCallback((next: Status) => {
    statusRef.current = next
    setStatus(next)
  }, [])

  const setCtrl = useCallback((armed: boolean) => {
    ctrlArmedRef.current = armed
    setCtrlArmed(armed)
  }, [])

  const send = useCallback((message: unknown) => {
    const socket = socketRef.current
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
  }, [])

  const canSendInput = useCallback(() => {
    const socket = socketRef.current
    return (
      inputAllowedRef.current &&
      statusRef.current === 'open' &&
      socket?.readyState === WebSocket.OPEN &&
      readySocketRef.current === socket
    )
  }, [])

  const sendInput = useCallback(
    (data: string) => {
      if (canSendInput()) send({ type: 'input', data })
    },
    [canSendInput, send],
  )

  // ------------------------------------------------------------- terminal

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    try {
      idRef.current = sessionStorage.getItem(storageKey)
    } catch {
      idRef.current = null
    }

    const term = new XTerm({
      // 13px remains compact while keeping shell output readable on a phone.
      fontSize: 13,
      lineHeight: 1.15,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      cursorBlink: true,
      scrollback: 5000,
      convertEol: false,
      disableStdin: !canSendInput(),
      theme: {
        background: '#0f1115',
        foreground: '#d4d4d8',
        cursor: '#818cf8',
        selectionBackground: '#3f3f46',
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(container)
    termRef.current = term

    let sizeFrame: number | null = null
    const syncSize = () => {
      if (sizeFrame !== null) return
      sizeFrame = requestAnimationFrame(() => {
        sizeFrame = null
        // An inactive terminal keeps its current grid while its container is hidden.
        if (!container.clientWidth || !container.clientHeight) return
        try {
          fit.fit()
        } catch {
          return
        }
        const previous = sizeRef.current
        const { cols, rows } = term
        if (previous.cols === cols && previous.rows === rows) return
        sizeRef.current = { cols, rows }
        // Only the first fit gates the socket; later grids are sent to the shell.
        if (!previous.cols) setSized(true)
        else send({ type: 'resize', cols, rows })
      })
    }
    // First fit must wait for layout, otherwise cols/rows come out as 2x1.
    syncSize()

    const dataSub = term.onData((data) => {
      if (!canSendInput()) return
      if (ctrlArmedRef.current && data.length === 1) {
        const code = data.toUpperCase().charCodeAt(0)
        // Ctrl+A..Ctrl+Z map to 0x01..0x1a.
        if (code >= 65 && code <= 90) {
          sendInput(String.fromCharCode(code - 64))
          setCtrl(false)
          return
        }
        setCtrl(false)
      }
      sendInput(data)
    })

    const observer = new ResizeObserver(syncSize)
    observer.observe(container)
    window.addEventListener('orientationchange', syncSize)

    if (
      autoFocusRef.current &&
      inputAllowedRef.current &&
      container.clientHeight &&
      (embedded || window.matchMedia('(pointer: fine)').matches)
    ) {
      term.focus()
    }

    return () => {
      if (sizeFrame !== null) cancelAnimationFrame(sizeFrame)
      observer.disconnect()
      window.removeEventListener('orientationchange', syncSize)
      dataSub.dispose()
      term.dispose()
      termRef.current = null
    }
  }, [canSendInput, send, sendInput, setCtrl, embedded, storageKey])

  // --------------------------------------------------------------- socket

  // biome-ignore lint/correctness/useExhaustiveDependencies: Advancing the generation reconnects the same terminal.
  useEffect(() => {
    if (!sized || !canConnect) return
    setPreview(undefined)
    let outputTail = ''
    let disposed = false
    exitedRef.current = false

    const query = new URLSearchParams({
      cwd: embedded ? reportedCwd.current || requestedCwd : requestedCwd,
      cols: String(sizeRef.current.cols),
      rows: String(sizeRef.current.rows),
    })
    // An id the server no longer knows is not an error: it hands back a fresh
    // shell and a new id in `ready`.
    if (idRef.current) query.set('id', idRef.current)
    if (initialShell) query.set('shell', initialShell)

    const socket = openRunnerSocket(runnerId, `/ws/terminal?${query}`)
    if (!socket) return
    socketRef.current = socket
    changeStatus('connecting')
    setError(null)

    socket.onmessage = (event) => {
      if (disposed) return
      let msg: ServerMessage
      try {
        msg = JSON.parse(event.data)
      } catch {
        return
      }
      const term = termRef.current
      switch (msg.type) {
        case 'ready': {
          readySocketRef.current = socket
          attemptRef.current = 0
          exitedRef.current = false
          changeStatus('open')
          setError(null)
          // The screen is about to be replaced wholesale by `snapshot`, so
          // whatever this xterm still holds (a previous connection's view after
          // a drop) has to go first or it shows through.
          term?.reset()
          // Guarded: a server older than this page does not send an id, and
          // storing the string "undefined" would then be sent back as one.
          if (msg.id) {
            idRef.current = msg.id
            try {
              sessionStorage.setItem(storageKey, msg.id)
            } catch {
              // The current connection can still reattach while this view is mounted.
            }
          }
          setShell(msg.shell)
          setPid(msg.pid)
          reportedCwd.current = msg.cwd
          setCwd(msg.cwd)
          // Only a brand-new shell gets the banner: writing into a restored
          // screen would put a line on it that the server's mirror does not
          // have, and the two drift apart from then on.
          if (!msg.attached && !embedded) term?.writeln(`\x1b[90m${msg.shell} · ${msg.cwd}\x1b[0m\r\n`)
          if (msg.attached) setNotice('已接回上次的终端')
          const { cols, rows } = sizeRef.current
          if (query.get('cols') !== String(cols) || query.get('rows') !== String(rows)) {
            socket.send(JSON.stringify({ type: 'resize', cols, rows }))
          }
          break
        }
        case 'snapshot':
        case 'output': {
          term?.write(msg.data)
          const chunk = outputTail + msg.data
          const link = findPreviewLink(chunk)
          outputTail =
            chunk
              .slice(-240)
              .split(/[\r\n]/)
              .at(-1) || ''
          if (link) {
            setPreview(link)
            const parsed = previewTarget(link)
            if (parsed) rememberService(runnerId, { cwd: reportedCwd.current }, parsed.port)
          }
          break
        }
        case 'exit':
          exitedRef.current = true
          changeStatus('exited')
          term?.writeln(`\r\n\x1b[90m[进程已退出，代码 ${msg.exitCode}]\x1b[0m`)
          break
        case 'error':
          changeStatus('error')
          setError(msg.message)
          break
        default:
          break
      }
    }

    socket.onclose = (event) => {
      if (disposed) return
      socketRef.current = null
      readySocketRef.current = null
      // 4401 is the session cookie; 4400 means the server already said why.
      if (event.code === 4401) {
        changeStatus('error')
        setError('登录已过期，请重新登录')
        return
      }
      if (event.code === 4400 || exitedRef.current) {
        if (statusRef.current !== 'error') changeStatus('exited')
        return
      }
      // An unexpected drop. Now that the shell outlives the socket, coming back
      // is lossless, so it is worth doing without being asked.
      if (attemptRef.current >= MAX_ATTEMPTS) {
        changeStatus('error')
        setError('连接已断开，请重试')
        return
      }
      const delay = Math.min(500 * 2 ** attemptRef.current, MAX_BACKOFF)
      attemptRef.current++
      changeStatus('connecting')
      retryRef.current = window.setTimeout(() => {
        retryRef.current = undefined
        setGeneration((g) => g + 1)
      }, delay)
    }

    socket.onerror = () => {
      // onclose always follows; the retry lives there.
    }

    return () => {
      disposed = true
      if (retryRef.current !== undefined) {
        clearTimeout(retryRef.current)
        retryRef.current = undefined
      }
      socket.close()
      socketRef.current = null
      readySocketRef.current = null
    }
  }, [sized, generation, requestedCwd, canConnect, embedded, initialShell, runnerId, storageKey, changeStatus])

  // Keepalive: phones drop idle sockets aggressively, and a shell that looks
  // alive but is not is worse than one that reconnects.
  useEffect(() => {
    if (!inputAllowed) termRef.current?.blur()
    if (!acceptingInput) {
      setConfirmRestart(false)
      if (ctrlArmedRef.current) setCtrl(false)
    }
  }, [inputAllowed, acceptingInput, setCtrl])

  useEffect(() => {
    if (!visible) return
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) send({ type: 'ping' })
    }, 45_000)
    return () => clearInterval(timer)
  }, [send, visible])

  // The reattach notice is for the moment of arrival, not for the session.
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 3000)
    return () => clearTimeout(timer)
  }, [notice])

  // --------------------------------------------------------------- render

  const retryNow = useCallback(() => {
    attemptRef.current = 0
    setGeneration((g) => g + 1)
  }, [])

  /**
   * Two different things, and the distinction is the whole feature: 重开 means
   * "same tab, new shell" (the server respawns it under the same id), while a
   * dead socket means "same shell, new socket" — and that one must keep the id.
   */
  const onReopen = useCallback(() => {
    if (!inputAllowedRef.current || statusRef.current === 'connecting') return
    const socket = socketRef.current
    if (socket?.readyState === WebSocket.OPEN && readySocketRef.current === socket) {
      changeStatus('connecting')
      send({ type: 'restart' })
    } else {
      retryNow()
    }
  }, [changeStatus, send, retryNow])

  useEffect(() => {
    onStatusChange?.(status, error ?? '', cwd, shell, pid)
  }, [status, error, shell, cwd, pid, onStatusChange])

  return (
    <div className="h-full flex flex-col overflow-hidden bg-background">
      {!embedded && (
        <header className="safe-top shrink-0 border-b border-border bg-background/95 backdrop-blur-xl">
          <ToolbarRow>
            <h1 className="flex shrink-0 items-center gap-1.5 pl-1 text-sm font-semibold">
              <TerminalIcon aria-hidden="true" className="size-4 text-muted-foreground" strokeWidth={1.8} />
              终端
            </h1>
            {visible && <RunnerSelector compact />}
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                status === 'open' ? 'bg-success' : status === 'connecting' ? 'bg-warning' : 'bg-muted-foreground'
              }`}
            />
            <span
              role="status"
              title={error ?? notice ?? shell ?? '正在启动 shell…'}
              className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground"
            >
              {status === 'connecting'
                ? '连接中…'
                : status === 'error'
                  ? '连接失败'
                  : status === 'exited'
                    ? '已退出'
                    : (notice ?? shell?.split(/[\\/]/).pop() ?? '已连接')}
            </span>
            <button
              type="button"
              onClick={() => setPickingDirectory(true)}
              disabled={!workspaceLoaded}
              title="选择终端目录"
              aria-label="选择终端目录"
              className="tap shrink-0 rounded-xl text-muted-foreground active:bg-secondary"
            >
              <FolderOpen className="size-5" strokeWidth={1.8} />
            </button>
            <button
              type="button"
              onClick={() => setMoreKeys((previous) => !previous)}
              aria-label="更多终端按键"
              aria-expanded={moreKeys}
              title="更多终端按键"
              className={`tap shrink-0 rounded-xl ${moreKeys ? 'bg-secondary text-foreground' : 'text-muted-foreground'} active:bg-raised`}
            >
              <Keyboard aria-hidden="true" className="size-5" strokeWidth={1.8} />
            </button>
            <button
              type="button"
              onClick={() => (status === 'open' ? setConfirmRestart(true) : onReopen())}
              disabled={!inputAllowed || status === 'connecting'}
              aria-label={status === 'open' ? '重开终端' : '重连终端'}
              title={status === 'open' ? '重开终端' : '重连终端'}
              className="tap shrink-0 rounded-xl text-muted-foreground active:bg-secondary"
            >
              <RotateCcw aria-hidden="true" className="size-5" strokeWidth={1.8} />
            </button>
          </ToolbarRow>
        </header>
      )}

      {embedded && status === 'connecting' && (
        <div role="status" className="shrink-0 border-b border-border px-3 py-2 text-xs text-muted-foreground">
          {workspaceLoaded && !requestedCwd ? '当前 Runner 没有可用的工作目录' : '正在连接终端…'}
        </div>
      )}
      {(status === 'error' || status === 'exited') && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-3 border-b border-border bg-card px-3 py-2 text-xs text-muted-foreground"
        >
          <span className="min-w-0 flex-1 break-words">{error ?? '终端进程已退出'}</span>
          <Button type="button" size="sm" variant="secondary" disabled={!inputAllowed} onClick={onReopen}>
            重连
          </Button>
        </div>
      )}
      {preview && (
        <div className="flex items-center gap-2 border-b border-border px-3 text-xs">
          <span className="min-w-0 flex-1 truncate font-mono">{preview}</span>
          <button
            type="button"
            className="min-h-11 shrink-0 text-primary md:min-h-8"
            onClick={() => {
              const parsed = previewTarget(preview)
              if (!parsed) return
              const target = previewAddress(parsed) + parsed.path
              if (embedded) previewTab({ runnerId, cwd: reportedCwd.current, target }, { inSecondary: true })
              else openMobilePreview(runnerId, target, { cwd: reportedCwd.current })
            }}
          >
            在执行机预览
          </button>
          <button
            type="button"
            aria-label="忽略预览"
            className="size-11 md:size-8"
            onClick={() => setPreview(undefined)}
          >
            ×
          </button>
        </div>
      )}
      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden px-1 pt-1" />

      {/* Phone keyboards have no Esc/Ctrl/arrows — this row is what makes the
          terminal usable at all on a touch device. */}
      {touchControls && (
        <div className="shrink-0 border-t border-border bg-card">
          <div className="grid grid-cols-6 gap-1.5 px-2 py-2">
            <button
              type="button"
              onClick={() => canSendInput() && setCtrl(!ctrlArmed)}
              aria-pressed={ctrlArmed}
              aria-label={ctrlArmed ? '取消 Ctrl 组合键' : '按下 Ctrl 组合键'}
              onPointerDown={(event) => event.preventDefault()}
              disabled={!acceptingInput}
              className={`min-h-11 rounded-lg px-1 py-2 text-[12px] disabled:opacity-50 ${
                ctrlArmed ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground'
              }`}
            >
              Ctrl
            </button>
            {KEYS.slice(0, 5).map((key) => (
              <button
                type="button"
                key={key.label}
                onClick={() => {
                  workbenchRuntime().onHaptic?.('light')
                  sendInput(key.seq)
                }}
                onPointerDown={(event) => event.preventDefault()}
                disabled={!acceptingInput}
                className="min-h-11 rounded-lg bg-secondary px-1 py-2 font-mono text-[12px] text-foreground/90 active:bg-raised disabled:opacity-50"
              >
                {key.label}
              </button>
            ))}
          </div>
          {moreKeys && (
            <div className="grid grid-cols-4 gap-1.5 px-2 pb-2 min-[390px]:grid-cols-7">
              {KEYS.slice(5).map((key) => (
                <button
                  type="button"
                  key={key.label}
                  onClick={() => {
                    workbenchRuntime().onHaptic?.('light')
                    sendInput(key.seq)
                  }}
                  onPointerDown={(event) => event.preventDefault()}
                  disabled={!acceptingInput}
                  className="min-h-11 rounded-lg bg-secondary px-1 font-mono text-[12px] text-foreground/90 active:bg-raised disabled:opacity-50"
                >
                  {key.label}
                </button>
              ))}
            </div>
          )}
          {embedded && (
            <button
              type="button"
              aria-expanded={moreKeys}
              onClick={() => setMoreKeys((previous) => !previous)}
              className="flex min-h-10 w-full items-center justify-center gap-2 px-2 text-xs text-muted-foreground"
            >
              <Keyboard aria-hidden="true" className="size-4" />
              {moreKeys ? '收起按键' : '更多按键'}
            </button>
          )}
        </div>
      )}
      {!embedded && acceptingInput && confirmRestart && (
        <Sheet title="重开终端" onClose={() => setConfirmRestart(false)}>
          <div className="space-y-4 px-4 pt-2 pb-4">
            <p className="text-sm leading-relaxed text-muted-foreground">当前终端内的进程会结束，并启动新的 Shell。</p>
            <Button
              type="button"
              variant="destructive"
              className="h-12 w-full"
              onClick={() => {
                setConfirmRestart(false)
                onReopen()
              }}
            >
              确认重开
            </Button>
          </div>
        </Sheet>
      )}
      {!embedded && pickingDirectory && (
        <DirectoryPickerSheet
          key={runnerId}
          projects={projects}
          initialPath={cwd || requestedCwd}
          title="选择新终端目录"
          onClose={() => setPickingDirectory(false)}
          onSelect={(path) => {
            setPickingDirectory(false)
            if (path === cwd) return
            idRef.current = null
            reportedCwd.current = ''
            try {
              sessionStorage.removeItem(storageKey)
            } catch {
              /* Storage may be unavailable. */
            }
            setSelectedDirectory({ runnerId, path })
            retryNow()
          }}
        />
      )}
    </div>
  )
}
