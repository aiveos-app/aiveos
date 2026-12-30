import { isolateHistory, redo, undo } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Range, StateField, type Text } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { createRoot, type Root } from 'react-dom/client'
import { MemoTableBlock } from './MemoTableBlock'
import { MemoDiagram } from './MemoDiagram'
import { readTable, type MarkdownNode } from './memoTable'
import type { BlockEditor } from './blockEditor'

export function mermaidFence(node: MarkdownNode, doc: Text) {
  if (node.parent?.name !== 'Document') return false
  const info = node.getChild('CodeInfo')
  return (
    !!info && /^mermaid(?:\s|$)/i.test(doc.sliceString(info.from, info.to)) && node.getChildren('CodeMark').length === 2
  )
}

// Keep a mounted editor across transactions. All writes go through CodeMirror
// so autosave, split view, undo and encryption share one source of truth.
const mounts = new WeakMap<HTMLElement, { root: Root; observer: ResizeObserver }>()
class BlockWidget extends WidgetType {
  constructor(
    readonly node: MarkdownNode,
    readonly doc: Text,
    readonly showSource: () => void,
  ) {
    super()
  }
  eq(other: BlockWidget) {
    const a = this.node,
      b = other.node
    return (
      a.name === b.name &&
      a.to - a.from === b.to - b.from &&
      ((this.doc === other.doc && a.from === b.from) || this.doc.slice(a.from, a.to).eq(other.doc.slice(b.from, b.to)))
    )
  }
  toDOM(view: EditorView) {
    const host = document.createElement('div')
    host.className = 'memo-live-block'
    const root = createRoot(host)
    const observer = new ResizeObserver(() => view.requestMeasure())
    observer.observe(host)
    mounts.set(host, { root, observer })
    this.draw(host, view, root)
    return host
  }
  updateDOM(host: HTMLElement, view: EditorView, old: this) {
    const root = mounts.get(host)?.root
    if (!root || this.node.from !== old.node.from || this.node.name !== old.node.name) return false
    this.draw(host, view, root)
    return true
  }
  destroy(host: HTMLElement) {
    const root = mounts.get(host)?.root
    mounts.get(host)?.observer.disconnect()
    mounts.delete(host)
    if (root) queueMicrotask(() => root.unmount())
  }
  draw(host: HTMLElement, view: EditorView, root: Root) {
    const source = this.doc.sliceString(this.node.from, this.node.to)
    const editor: BlockEditor = {
      host,
      source: () => {
        if (!host.isConnected) return
        const anchor = view.posAtDOM(host)
        view.dispatch({ selection: { anchor }, scrollIntoView: true })
        this.showSource()
      },
      history: (forward) => {
        const fromCell = document.activeElement?.classList.contains('memo-cell-input')
        if (forward) redo(view)
        else undo(view)
        if (fromCell) view.focus()
      },
      replace: (next, typing) => {
        if (next === source || !host.isConnected) return
        const at = view.posAtDOM(host)
        if (view.state.doc.sliceString(at, at + source.length) !== source) return
        // Only replace the changed span, preserving Markdown outside it.
        let start = 0,
          end = 0
        const len = Math.min(next.length, source.length)
        while (start < len && next[start] === source[start]) start++
        while (end < len - start && next[next.length - end - 1] === source[source.length - end - 1]) end++
        view.dispatch({
          changes: { from: at + start, to: at + source.length - end, insert: next.slice(start, next.length - end) },
          annotations: typing ? [] : [isolateHistory.of('full')],
          userEvent: typing ? 'input.type' : 'input',
        })
      },
    }
    if (this.node.name === 'Table') {
      const table = readTable(this.node, this.doc)
      root.render(
        table ? (
          <MemoTableBlock table={table} editor={editor} />
        ) : (
          <button type="button" onClick={editor.source}>
            表格过大，点击编辑源码
          </button>
        ),
      )
    } else root.render(<MemoDiagram source={source} editor={editor} />)
  }
}

export function livePreviewBlocks(showSource: () => void) {
  const ranges = (state: EditorState) => {
    const items: Range<Decoration>[] = []
    syntaxTree(state).iterate({
      enter(ref) {
        if (ref.name === 'Table' || (ref.name === 'FencedCode' && mermaidFence(ref.node, state.doc))) {
          const widget = new BlockWidget(ref.node, state.doc, showSource)
          items.push(Decoration.replace({ block: true, widget }).range(ref.from, ref.to))
        }
        return ['Document', 'Blockquote', 'OrderedList', 'BulletList', 'ListItem'].includes(ref.name)
      },
    })
    return Decoration.set(items)
  }
  const blocks = StateField.define({
    create: ranges,
    update(value, tr) {
      return syntaxTree(tr.startState) === syntaxTree(tr.state) && !tr.docChanged ? value : ranges(tr.state)
    },
    provide: (field) => [
      EditorView.decorations.from(field),
      EditorView.atomicRanges.of((view) => view.state.field(field)),
    ],
  })
  return [
    blocks,
    EditorView.domEventHandlers({
      beforeinput(event, view) {
        // Native selection can stop before a non-editable widget at the end of
        // the document. Honour CodeMirror's full range on text replacement.
        if (event.isComposing || event.inputType !== 'insertText' || !event.data || !event.cancelable) return false
        const { from, to } = view.state.selection.main
        if (from === to || !view.state.field(blocks).size || to !== view.state.doc.length) return false
        event.preventDefault()
        view.dispatch({ ...view.state.replaceSelection(event.data), userEvent: 'input.type', scrollIntoView: true })
        return true
      },
      keydown(event, view) {
        const { empty, head } = view.state.selection.main
        if (!empty || event.isComposing || !['Backspace', 'Delete'].includes(event.key)) return false
        let atBlock = false
        view.state.field(blocks).between(head, head, (from, to) => {
          if (head === (event.key === 'Backspace' ? to : from)) atBlock = true
        })
        return atBlock
      },
    }),
  ]
}
