import { HighlightStyle, syntaxTree } from '@codemirror/language'
import { type EditorState, RangeSetBuilder } from '@codemirror/state'
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { mermaidFence } from './livePreviewBlocks'
import { tags as lezerTags } from '@lezer/highlight'
import {
  BulletWidget,
  CheckboxWidget,
  CodeFenceHeaderWidget,
  HiddenFenceWidget,
  HorizontalRuleWidget,
  type PendingDecoration,
  pushCodeSyntaxTokens,
} from './livePreviewWidgets'

const HEADING_CLASSES: Record<string, string> = {
  SetextHeading1: 'memo-cm-h1',
  SetextHeading2: 'memo-cm-h2',
  ATXHeading1: 'memo-cm-h1',
  ATXHeading2: 'memo-cm-h2',
  ATXHeading3: 'memo-cm-h3',
  ATXHeading4: 'memo-cm-h4',
  ATXHeading5: 'memo-cm-h5',
  ATXHeading6: 'memo-cm-h6',
}

const INLINE_TAG_RE = /(?:^|[\s(（[【,，;；])(#[\p{L}\p{N}_/-]{1,32})/gu

function selectionTouches(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

function selectionTouchesLine(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos)
  return selectionTouches(state, line.from, line.to)
}

function buildLivePreviewDecorations(view: EditorView): DecorationSet {
  const state = view.state
  const items: PendingDecoration[] = []
  const styledLines = new Set<number>()
  const marker = (from: number, to: number, editing: boolean) => {
    if (to <= from || state.doc.lineAt(from).to < to) return
    const deco = editing ? Decoration.mark({ class: 'memo-cm-syntax-dim' }) : Decoration.replace({})
    items.push({ from, to, deco, priority: editing ? 3 : 1, isReplace: !editing })
  }
  const codeLineStarts = new Set<number>()

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        const name = node.name
        const nodeFrom = node.from
        const nodeTo = node.to

        if (name === 'Table') return false

        if (name === 'CodeBlock') {
          const last = state.doc.lineAt(Math.min(nodeTo, to)).number
          for (let n = state.doc.lineAt(Math.max(nodeFrom, from)).number; n <= last; n++) {
            const line = state.doc.line(n)
            if (codeLineStarts.has(line.from)) continue
            codeLineStarts.add(line.from)
            items.push({
              from: line.from,
              to: line.from,
              deco: Decoration.line({ class: 'memo-cm-code-body' }),
              priority: 0,
            })
            pushCodeSyntaxTokens(line.text, line.from, items)
          }
          return false
        }

        if (name === 'FencedCode') {
          if (mermaidFence(node.node, state.doc)) return false
          const startLine = state.doc.lineAt(nodeFrom).number
          const endLine = state.doc.lineAt(nodeTo).number
          const openingLine = state.doc.line(startLine)
          const closingLine = state.doc.line(endLine)
          const hasClosingFence = endLine > startLine && /^\s*(?:`{3,}|~{3,})\s*$/.test(closingLine.text)
          const bodyEndLine = hasClosingFence ? endLine - 1 : endLine
          const bodyLines: string[] = []
          for (let l = startLine + 1; l <= bodyEndLine; l++) bodyLines.push(state.doc.line(l).text)
          const rawCode = bodyLines.join('\n')

          for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
            const line = state.doc.line(lineNo)
            if (codeLineStarts.has(line.from)) continue
            codeLineStarts.add(line.from)
            if (lineNo === startLine) {
              items.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({ class: 'memo-cm-code-start' }),
                priority: 0,
              })
              if (!selectionTouchesLine(state, line.from)) {
                items.push({
                  from: line.from,
                  to: line.to,
                  deco: Decoration.replace({ widget: new CodeFenceHeaderWidget(openingLine.text, rawCode) }),
                  priority: 1,
                  isReplace: true,
                })
              } else {
                items.push({
                  from: line.from,
                  to: line.to,
                  deco: Decoration.mark({ class: 'memo-cm-syntax-dim' }),
                  priority: 3,
                })
              }
            } else if (hasClosingFence && lineNo === endLine) {
              items.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({ class: 'memo-cm-code-end' }),
                priority: 0,
              })
              if (!selectionTouchesLine(state, line.from)) {
                items.push({
                  from: line.from,
                  to: line.to,
                  deco: Decoration.replace({ widget: new HiddenFenceWidget() }),
                  priority: 1,
                  isReplace: true,
                })
              } else {
                items.push({
                  from: line.from,
                  to: line.to,
                  deco: Decoration.mark({ class: 'memo-cm-syntax-dim' }),
                  priority: 3,
                })
              }
            } else {
              items.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({ class: 'memo-cm-code-body' }),
                priority: 0,
              })
              pushCodeSyntaxTokens(line.text, line.from, items)
            }
          }
          return false
        }

        if (name in HEADING_CLASSES) {
          const line = state.doc.lineAt(nodeFrom)
          if (!styledLines.has(line.from)) {
            styledLines.add(line.from)
            items.push({
              from: line.from,
              to: line.from,
              deco: Decoration.line({ class: HEADING_CLASSES[name] }),
              priority: 0,
            })
          }
          const editing = view.hasFocus && selectionTouches(state, nodeFrom, nodeTo)
          const [start, end] = node.node.getChildren('HeaderMark')
          if (name.startsWith('Setext')) {
            if (start) {
              const underline = state.doc.lineAt(start.from)
              marker(start.from, start.to, editing)
              if (!editing)
                items.push({
                  from: underline.from,
                  to: underline.from,
                  deco: Decoration.line({ class: 'memo-cm-heading-rule' }),
                  priority: 0,
                })
            }
          } else if (start) {
            const padding = /^\s*/.exec(state.doc.sliceString(start.to, line.to))?.[0].length ?? 0
            marker(start.from, start.to + padding, editing)
            if (end) marker(end.from, end.to, editing)
          }
          return
        }

        if (name === 'Blockquote') {
          const startLine = state.doc.lineAt(nodeFrom).number
          const endLine = state.doc.lineAt(nodeTo).number
          for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
            const line = state.doc.line(lineNo)
            items.push({
              from: line.from,
              to: line.from,
              deco: Decoration.line({ class: 'memo-cm-quote-line' }),
              priority: 0,
            })
            const quoteMark = /^\s*>\s?/.exec(line.text)
            if (quoteMark) {
              if (!selectionTouchesLine(state, line.from)) {
                items.push({
                  from: line.from,
                  to: line.from + quoteMark[0].length,
                  deco: Decoration.replace({}),
                  priority: 1,
                  isReplace: true,
                })
              } else {
                items.push({
                  from: line.from,
                  to: line.from + quoteMark[0].length,
                  deco: Decoration.mark({ class: 'memo-cm-syntax-dim' }),
                  priority: 3,
                })
              }
            }
          }
          return
        }

        if (name === 'HorizontalRule') {
          if (!selectionTouchesLine(state, nodeFrom)) {
            items.push({
              from: nodeFrom,
              to: nodeTo,
              deco: Decoration.replace({ widget: new HorizontalRuleWidget() }),
              priority: 1,
              isReplace: true,
            })
          }
          return
        }

        if (name === 'TaskMarker') {
          const raw = state.doc.sliceString(nodeFrom, nodeTo)
          const checked = /\[[xX]\]/.test(raw)
          const line = state.doc.lineAt(nodeFrom)
          const prefixBeforeMarker = state.doc.sliceString(line.from, nodeFrom)
          const bulletMatch = /^(\s*)([-*+]\s+)$/.exec(prefixBeforeMarker)
          const replaceFrom = bulletMatch ? line.from + bulletMatch[1].length : nodeFrom
          if (!selectionTouches(state, replaceFrom, nodeTo)) {
            items.push({
              from: replaceFrom,
              to: nodeTo,
              deco: Decoration.replace({ widget: new CheckboxWidget(checked, nodeFrom, nodeTo) }),
              priority: 2,
              isReplace: true,
            })
          } else {
            items.push({
              from: replaceFrom,
              to: nodeTo,
              deco: Decoration.mark({ class: 'memo-cm-syntax-dim' }),
              priority: 3,
            })
          }
          if (checked && nodeTo + 1 < line.to) {
            items.push({
              from: nodeTo + 1,
              to: line.to,
              deco: Decoration.mark({ class: 'memo-cm-task-done' }),
              priority: 3,
            })
          }
          return
        }

        if (name === 'ListMark') {
          const raw = state.doc.sliceString(nodeFrom, nodeTo)
          if (/^\d+[.)]$/.test(raw)) {
            items.push({ from: nodeFrom, to: nodeTo, deco: Decoration.mark({ class: 'memo-cm-ordinal' }), priority: 3 })
          } else if (raw === '-' || raw === '*' || raw === '+') {
            const line = state.doc.lineAt(nodeFrom)
            const rest = state.doc.sliceString(nodeTo, line.to)
            if (!/^\s+\[[ xX]\]/.test(rest) && !selectionTouches(state, nodeFrom, nodeTo)) {
              items.push({
                from: nodeFrom,
                to: nodeTo,
                deco: Decoration.replace({ widget: new BulletWidget() }),
                priority: 2,
                isReplace: true,
              })
            }
          }
          return
        }

        if (name === 'StrongEmphasis' || name === 'Emphasis' || name === 'Strikethrough' || name === 'InlineCode') {
          const raw = state.doc.sliceString(nodeFrom, nodeTo)
          const cls =
            name === 'StrongEmphasis'
              ? 'memo-cm-strong'
              : name === 'Emphasis'
                ? 'memo-cm-em'
                : name === 'Strikethrough'
                  ? 'memo-cm-strike'
                  : 'memo-cm-inline-code'
          const markerLen =
            name === 'StrongEmphasis' || name === 'Strikethrough'
              ? 2
              : name === 'Emphasis'
                ? 1
                : (raw.match(/^`+/)?.[0].length ?? 1)
          if (nodeTo - nodeFrom > markerLen * 2) {
            items.push({
              from: nodeFrom + markerLen,
              to: nodeTo - markerLen,
              deco: Decoration.mark({ class: cls }),
              priority: 3,
            })
            const editing = view.hasFocus && selectionTouches(state, nodeFrom, nodeTo)
            marker(nodeFrom, nodeFrom + markerLen, editing)
            marker(nodeTo - markerLen, nodeTo, editing)
          }
          return
        }

        if (name === 'Escape') {
          marker(nodeFrom, nodeFrom + 1, view.hasFocus && selectionTouches(state, nodeFrom, nodeTo))
          return
        }

        if (name === 'Link' || name === 'Autolink' || name === 'URL') {
          if (name === 'URL' && ['Link', 'Autolink', 'Image'].includes(node.node.parent?.name ?? '')) return
          const url = name === 'URL' ? node : node.node.getChild('URL')
          if (!url) return
          const href = state.doc.sliceString(url.from, url.to)
          const [open, close] = node.node.getChildren('LinkMark')
          const labelStart = open?.to ?? nodeFrom
          const labelEnd = close?.from ?? nodeTo
          if (labelStart >= labelEnd || state.doc.lineAt(labelEnd).to < nodeTo) return
          items.push({
            from: labelStart,
            to: labelEnd,
            deco: Decoration.mark({ class: 'memo-cm-link', attributes: { 'data-href': href } }),
            priority: 3,
          })
          const editing = view.hasFocus && selectionTouches(state, nodeFrom, nodeTo)
          marker(nodeFrom, labelStart, editing)
          marker(labelEnd, nodeTo, editing)
        }
      },
    })

    let pos = from
    while (pos <= to) {
      const line = state.doc.lineAt(pos)
      if (!codeLineStarts.has(line.from)) {
        INLINE_TAG_RE.lastIndex = 0
        for (const match of line.text.matchAll(INLINE_TAG_RE)) {
          const tag = match[1]
          if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(tag)) continue
          const offset = (match.index ?? 0) + match[0].length - tag.length
          const tagFrom = line.from + offset
          items.push({
            from: tagFrom,
            to: tagFrom + tag.length,
            deco: Decoration.mark({ class: 'memo-cm-tag' }),
            priority: 4,
          })
        }
      }
      if (line.to >= to) break
      pos = line.to + 1
    }
  }

  items.sort((a, b) => a.from - b.from || a.to - b.to || a.priority - b.priority)
  const builder = new RangeSetBuilder<Decoration>()
  let lastReplaceTo = -1
  for (const item of items) {
    if (item.isReplace && item.from < lastReplaceTo) continue
    builder.add(item.from, item.to, item.deco)
    if (item.isReplace) lastReplaceTo = Math.max(lastReplaceTo, item.to)
  }
  return builder.finish()
}

export const livePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = buildLivePreviewDecorations(view)
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.focusChanged ||
        update.viewportChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = buildLivePreviewDecorations(update.view)
      }
    }
  },
  { decorations: (v) => v.decorations },
)

export const rawHighlightStyle = HighlightStyle.define([
  { tag: lezerTags.heading, color: '#f4f4f5', fontWeight: '700' },
  { tag: lezerTags.strong, fontWeight: '700' },
  { tag: lezerTags.emphasis, fontStyle: 'italic' },
  { tag: lezerTags.strikethrough, textDecoration: 'line-through', opacity: '0.65' },
  { tag: lezerTags.monospace, color: '#93c5fd' },
  { tag: lezerTags.link, color: '#60a5fa', textDecoration: 'underline' },
  { tag: lezerTags.url, color: '#60a5fa' },
  { tag: lezerTags.quote, color: '#a1a1aa' },
  { tag: lezerTags.processingInstruction, color: '#71717a' },
])
