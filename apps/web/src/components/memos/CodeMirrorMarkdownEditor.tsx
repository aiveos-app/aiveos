import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownKeymap } from '@codemirror/lang-markdown'
import { syntaxHighlighting } from '@codemirror/language'
import { Compartment, EditorState, type Extension } from '@codemirror/state'
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view'
import { GFM } from '@lezer/markdown'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { livePreviewPlugin, rawHighlightStyle } from './livePreviewExtension'
import { filterSlashCommands, SelectionBubbleBar, type SlashCommandItem, SlashCommandPopup } from './MemoFloatingMenus'
import './memo-editor.css'

export interface CodeMirrorEditorHandle {
  focus: () => void
  insertSnippet: (before: string, after?: string, fallbackText?: string) => void
  toggleWrap: (marker: string, fallbackText?: string) => void
  insertLinePrefix: (prefix: string) => void
  scrollToLine: (lineNumber: number) => void
}

function wrapSelection(view: EditorView, marker: string, fallbackText = ''): boolean {
  const { from, to } = view.state.selection.main
  const selected = view.state.doc.sliceString(from, to)
  const text = selected || fallbackText
  const insert = `${marker}${text}${marker}`
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + marker.length, head: from + marker.length + text.length },
  })
  return true
}

function insertLink(view: EditorView): boolean {
  const { from, to } = view.state.selection.main
  const selected = view.state.doc.sliceString(from, to) || '链接文字'
  const insert = `[${selected}](https://)`
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + selected.length + 3, head: from + insert.length - 1 },
  })
  return true
}

interface SlashState {
  from: number
  to: number
  query: string
  coords: { left: number; top: number }
}

interface BubbleState {
  text: string
  coords: { left: number; top: number }
}

export interface CodeMirrorMarkdownEditorProps {
  value: string
  onChange: (value: string) => void
  livePreview?: boolean
  centered?: boolean
  placeholder?: string
  autoFocus?: boolean
  onSaveShortcut?: () => void
  onSendSelection?: (selectedText: string) => void
  ariaLabel?: string
}

const CodeMirrorMarkdownEditor = forwardRef<CodeMirrorEditorHandle, CodeMirrorMarkdownEditorProps>(
  function CodeMirrorMarkdownEditor(
    {
      value,
      onChange,
      livePreview = true,
      centered = false,
      placeholder = '开始书写… 输入 / 插入块，选中文字唤出格式条，支持 #标签 和 - [ ] 待办',
      autoFocus = false,
      onSaveShortcut,
      onSendSelection,
      ariaLabel = 'Markdown 备忘录编辑器',
    },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement>(null)
    const viewRef = useRef<EditorView | null>(null)
    const liveCompartment = useRef(new Compartment())
    const onChangeRef = useRef(onChange)
    const onSaveRef = useRef(onSaveShortcut)
    onChangeRef.current = onChange
    onSaveRef.current = onSaveShortcut

    const [slash, setSlash] = useState<SlashState | null>(null)
    const [slashIndex, setSlashIndex] = useState(0)
    const [bubble, setBubble] = useState<BubbleState | null>(null)
    const slashRef = useRef<SlashState | null>(null)
    const slashIndexRef = useRef(0)
    slashRef.current = slash
    slashIndexRef.current = slashIndex

    const slashItems = slash ? filterSlashCommands(slash.query) : []

    const applySlashCommand = useCallback((item: SlashCommandItem) => {
      const view = viewRef.current
      const active = slashRef.current
      if (!view || !active) return
      const cursorPos = active.from + (item.cursorOffset ?? item.insert.length)
      view.dispatch({
        changes: { from: active.from, to: active.to, insert: item.insert },
        selection: { anchor: cursorPos },
      })
      setSlash(null)
      setSlashIndex(0)
      view.focus()
    }, [])

    const applySlashRef = useRef(applySlashCommand)
    applySlashRef.current = applySlashCommand

    useImperativeHandle(ref, () => ({
      focus: () => viewRef.current?.focus(),
      insertSnippet: (before: string, after = '', fallbackText = '') => {
        const view = viewRef.current
        if (!view) return
        const { from, to } = view.state.selection.main
        const selected = view.state.doc.sliceString(from, to) || fallbackText
        const insert = `${before}${selected}${after}`
        view.dispatch({
          changes: { from, to, insert },
          selection: { anchor: from + before.length, head: from + before.length + selected.length },
        })
        view.focus()
      },
      toggleWrap: (marker: string, fallbackText = '') => {
        const view = viewRef.current
        if (!view) return
        wrapSelection(view, marker, fallbackText)
        view.focus()
      },
      insertLinePrefix: (prefix: string) => {
        const view = viewRef.current
        if (!view) return
        const { head } = view.state.selection.main
        const line = view.state.doc.lineAt(head)
        const already = line.text.startsWith(prefix)
        view.dispatch({
          changes: already
            ? { from: line.from, to: line.from + prefix.length, insert: '' }
            : { from: line.from, to: line.from, insert: prefix },
        })
        view.focus()
      },
      scrollToLine: (lineNumber: number) => {
        const view = viewRef.current
        if (!view) return
        const clamped = Math.max(1, Math.min(lineNumber, view.state.doc.lines))
        const line = view.state.doc.line(clamped)
        view.dispatch({
          selection: { anchor: line.from },
          effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 48 }),
        })
        view.focus()
      },
    }))

    // biome-ignore lint/correctness/useExhaustiveDependencies: Editor mounts once; external value and livePreview sync via dedicated effects.
    useEffect(() => {
      const host = hostRef.current
      if (!host) return

      const updateFloatingUi = (view: EditorView) => {
        const sel = view.state.selection.main
        // Selection bubble toolbar
        if (!sel.empty && sel.to - sel.from <= 2000 && view.hasFocus) {
          const selected = view.state.doc.sliceString(sel.from, sel.to)
          if (selected.trim()) {
            const startCoords = view.coordsAtPos(sel.from)
            const endCoords = view.coordsAtPos(sel.to)
            if (startCoords && endCoords) {
              const midX = Math.max(130, Math.min(window.innerWidth - 130, (startCoords.left + endCoords.right) / 2))
              const topY = Math.max(48, Math.min(startCoords.top, endCoords.top) - 8)
              setBubble({ text: selected, coords: { left: midX, top: topY } })
              setSlash(null)
              return
            }
          }
        }
        setBubble(null)

        // Slash command detection at empty caret
        if (sel.empty && view.hasFocus) {
          const line = view.state.doc.lineAt(sel.head)
          const before = line.text.slice(0, sel.head - line.from)
          const slashMatch = /(?:^|\s)\/([a-zA-Z0-9\u4e00-\u9fa5]*)$/.exec(before)
          if (slashMatch) {
            const slashStart = sel.head - slashMatch[1].length - 1
            const coords = view.coordsAtPos(sel.head)
            if (coords) {
              const left = Math.max(12, Math.min(window.innerWidth - 260, coords.left))
              const top = Math.min(window.innerHeight - 280, coords.bottom + 6)
              setSlash({ from: slashStart, to: sel.head, query: slashMatch[1], coords: { left, top } })
              setSlashIndex(0)
              return
            }
          }
        }
        setSlash(null)
      }

      const modeExtension: Extension = livePreview ? [livePreviewPlugin] : []
      const state = EditorState.create({
        doc: value,
        extensions: [
          history(),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': ariaLabel }),
          markdown({ extensions: [GFM] }),
          syntaxHighlighting(rawHighlightStyle),
          cmPlaceholder(placeholder),
          liveCompartment.current.of(modeExtension),
          keymap.of([
            {
              key: 'ArrowDown',
              run: () => {
                const active = slashRef.current
                if (!active) return false
                const list = filterSlashCommands(active.query)
                if (!list.length) return false
                setSlashIndex((i) => (i + 1) % list.length)
                return true
              },
            },
            {
              key: 'ArrowUp',
              run: () => {
                const active = slashRef.current
                if (!active) return false
                const list = filterSlashCommands(active.query)
                if (!list.length) return false
                setSlashIndex((i) => (i - 1 + list.length) % list.length)
                return true
              },
            },
            {
              key: 'Enter',
              run: () => {
                const active = slashRef.current
                if (!active) return false
                const list = filterSlashCommands(active.query)
                const picked = list[slashIndexRef.current] ?? list[0]
                if (!picked) return false
                applySlashRef.current(picked)
                return true
              },
            },
            {
              key: 'Escape',
              run: () => {
                if (slashRef.current) {
                  setSlash(null)
                  return true
                }
                setBubble(null)
                return false
              },
            },
            { key: 'Mod-b', run: (v) => wrapSelection(v, '**', '粗体') },
            { key: 'Mod-i', run: (v) => wrapSelection(v, '*', '斜体') },
            { key: 'Mod-e', run: (v) => wrapSelection(v, '`', 'code') },
            { key: 'Mod-Shift-x', run: (v) => wrapSelection(v, '~~', '删除线') },
            { key: 'Mod-k', run: insertLink },
            {
              key: 'Mod-Enter',
              run: () => {
                onSaveRef.current?.()
                return true
              },
            },
            indentWithTab,
            ...markdownKeymap,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.domEventHandlers({
            paste(event, view) {
              const text = event.clipboardData?.getData('text/plain')?.trim()
              if (!text || !/^https?:\/\/\S+$/i.test(text)) return false
              const { from, to } = view.state.selection.main
              if (from === to) return false
              const selected = view.state.doc.sliceString(from, to)
              event.preventDefault()
              view.dispatch({ changes: { from, to, insert: `[${selected}](${text})` } })
              return true
            },
            click(event) {
              if (!(event.metaKey || event.ctrlKey)) return false
              const target = event.target as HTMLElement | null
              const href = target?.closest<HTMLElement>('[data-href]')?.dataset.href
              if (href && /^https?:\/\//i.test(href)) {
                window.open(href, '_blank', 'noopener,noreferrer')
                return true
              }
              return false
            },
            scroll() {
              setBubble(null)
              setSlash(null)
              return false
            },
            blur() {
              window.setTimeout(() => {
                setBubble(null)
                setSlash(null)
              }, 140)
              return false
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString())
            if (update.docChanged || update.selectionSet || update.focusChanged) {
              updateFloatingUi(update.view)
            }
          }),
        ],
      })

      const view = new EditorView({ state, parent: host })
      viewRef.current = view
      if (autoFocus) view.focus()
      return () => {
        view.destroy()
        viewRef.current = null
      }
    }, [])

    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      const current = view.state.doc.toString()
      if (current !== value) {
        view.dispatch({ changes: { from: 0, to: current.length, insert: value } })
      }
    }, [value])

    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      view.dispatch({
        effects: liveCompartment.current.reconfigure(livePreview ? [livePreviewPlugin] : []),
      })
    }, [livePreview])

    return (
      <div
        ref={hostRef}
        className={`memo-cm-host ${livePreview ? '' : 'memo-cm-raw'} ${centered ? 'memo-cm-centered' : ''}`}
      >
        {slash && (
          <SlashCommandPopup
            coords={slash.coords}
            items={slashItems}
            selectedIndex={Math.min(slashIndex, Math.max(0, slashItems.length - 1))}
            onHover={setSlashIndex}
            onSelect={applySlashCommand}
          />
        )}
        {bubble && (
          <SelectionBubbleBar
            coords={bubble.coords}
            onBold={() => viewRef.current && wrapSelection(viewRef.current, '**', '粗体')}
            onItalic={() => viewRef.current && wrapSelection(viewRef.current, '*', '斜体')}
            onStrike={() => viewRef.current && wrapSelection(viewRef.current, '~~', '删除线')}
            onInlineCode={() => viewRef.current && wrapSelection(viewRef.current, '`', 'code')}
            onLink={() => viewRef.current && insertLink(viewRef.current)}
            onSendSelection={
              onSendSelection
                ? () => {
                    onSendSelection(bubble.text)
                    setBubble(null)
                  }
                : undefined
            }
          />
        )}
      </div>
    )
  },
)

export default CodeMirrorMarkdownEditor
