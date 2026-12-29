import { FitAddon } from '@xterm/addon-fit'
import { Terminal as XTerm } from '@xterm/xterm'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { findPreviewLink, previewTarget, rememberService } from '../../lib/preview'
import { openRunnerSocket, type RunnerSocket } from '../../lib/runtime'
import { MAX_ATTEMPTS, MAX_BACKOFF, type ServerMessage, type TerminalStatus } from './constants'
import { bindTerminalClipboard } from './terminalClipboard'

export interface UseTerminalConnectionOptions {
  runnerId: string
  storageKey: string
  requestedCwd: string
  canConnect: boolean
  initialShell?: string
  embedded: boolean
  visible: boolean
  inputEnabled: boolean
  autoFocus: boolean
  onStatusChange?: (status: TerminalStatus, label: string, cwd: string, shell: string, pid?: number) => void
  onPreviewDetected: (link: string | undefined) => void
  onInputDisabled?: () => void
}

export function useTerminalConnection({
  runnerId,
  storageKey,
  requestedCwd,
  canConnect,
  initialShell,
  embedded,
  visible,
  inputEnabled,
  autoFocus,
  onStatusChange,
  onPreviewDetected,
  onInputDisabled,
}: UseTerminalConnectionOptions) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const socketRef = useRef<RunnerSocket | null>(null)
  const readySocketRef = useRef<RunnerSocket | null>(null)
  /** The shell this tab is attached to; updated by every `ready`. */
  const idRef = useRef<string | null>(null)
  const reportedCwd = useRef('')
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

  const [status, setStatus] = useState<TerminalStatus>('connecting')
  const statusRef = useRef<TerminalStatus>('connecting')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [shell, setShell] = useState('')
  const [pid, setPid] = useState<number>()
  const [cwd, setCwd] = useState('')
  const [ctrlArmed, setCtrlArmed] = useState(false)
  /** Flips once the first fit has produced a real geometry. */
  const [sized, setSized] = useState(false)
  const [generation, setGeneration] = useState(0)

  const inputAllowed = visible && inputEnabled
  const acceptingInput = inputAllowed && status === 'open'
  const inputAllowedRef = useRef(inputAllowed)
  const autoFocusRef = useRef(autoFocus)
  autoFocusRef.current = autoFocus

  useLayoutEffect(() => {
    inputAllowedRef.current = inputAllowed
    if (termRef.current) termRef.current.options.disableStdin = !acceptingInput
  }, [inputAllowed, acceptingInput])

  const changeStatus = useCallback((next: TerminalStatus) => {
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

    const clipboardSub = bindTerminalClipboard({
      term,
      container,
      canSendInput,
      onBeforePaste: () => {
        if (ctrlArmedRef.current) setCtrl(false)
      },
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
      clipboardSub.dispose()
      dataSub.dispose()
      term.dispose()
      termRef.current = null
    }
  }, [canSendInput, send, sendInput, setCtrl, embedded, storageKey])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Advancing the generation reconnects the same terminal.
  useEffect(() => {
    if (!sized || !canConnect) return
    onPreviewDetected(undefined)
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
          term?.reset()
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
            onPreviewDetected(link)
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
      if (event.code === 4401) {
        changeStatus('error')
        setError('登录已过期，请重新登录')
        return
      }
      if (event.code === 4400 || exitedRef.current) {
        if (statusRef.current !== 'error') changeStatus('exited')
        return
      }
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
  }, [
    sized,
    generation,
    requestedCwd,
    canConnect,
    embedded,
    initialShell,
    runnerId,
    storageKey,
    changeStatus,
    onPreviewDetected,
  ])

  useEffect(() => {
    if (!inputAllowed) termRef.current?.blur()
    if (!acceptingInput) {
      onInputDisabled?.()
      if (ctrlArmedRef.current) setCtrl(false)
    }
  }, [inputAllowed, acceptingInput, setCtrl, onInputDisabled])

  useEffect(() => {
    if (!visible) return
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) send({ type: 'ping' })
    }, 45_000)
    return () => clearInterval(timer)
  }, [send, visible])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 3000)
    return () => clearTimeout(timer)
  }, [notice])

  const retryNow = useCallback(() => {
    attemptRef.current = 0
    setGeneration((g) => g + 1)
  }, [])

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

  const resetSessionForDirectoryChange = useCallback(() => {
    idRef.current = null
    reportedCwd.current = ''
    try {
      sessionStorage.removeItem(storageKey)
    } catch {
      /* Storage may be unavailable. */
    }
  }, [storageKey])

  useEffect(() => {
    onStatusChange?.(status, error ?? '', cwd, shell, pid)
  }, [status, error, shell, cwd, pid, onStatusChange])

  return {
    containerRef,
    reportedCwd,
    status,
    error,
    notice,
    shell,
    cwd,
    ctrlArmed,
    inputAllowed,
    acceptingInput,
    canSendInput,
    setCtrl,
    sendInput,
    retryNow,
    onReopen,
    resetSessionForDirectoryChange,
  }
}
