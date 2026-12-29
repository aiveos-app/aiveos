import { Decoration, type EditorView, WidgetType } from '@codemirror/view'

export class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly from: number,
    readonly to: number,
  ) {
    super()
  }

  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.from === this.from && other.to === this.to
  }

  toDOM(view: EditorView) {
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = this.checked
    input.className = 'memo-cm-checkbox'
    input.setAttribute('aria-label', this.checked ? '取消完成任务' : '完成任务')
    input.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
      view.dispatch({
        changes: { from: this.from, to: this.to, insert: this.checked ? '[ ]' : '[x]' },
      })
    })
    return input
  }

  ignoreEvent() {
    return true
  }
}

export class BulletWidget extends WidgetType {
  toDOM() {
    const el = document.createElement('span')
    el.className = 'memo-cm-bullet'
    el.textContent = '•'
    el.setAttribute('aria-hidden', 'true')
    return el
  }
}

export class HorizontalRuleWidget extends WidgetType {
  toDOM() {
    const el = document.createElement('span')
    el.className = 'memo-cm-hr-widget'
    el.setAttribute('aria-hidden', 'true')
    return el
  }
}

export class CodeFenceHeaderWidget extends WidgetType {
  constructor(
    readonly language: string,
    readonly code: string,
  ) {
    super()
  }

  eq(other: CodeFenceHeaderWidget) {
    return other.language === this.language && other.code === this.code
  }

  toDOM() {
    const bar = document.createElement('span')
    bar.className = 'memo-cm-code-header'

    const lang = document.createElement('span')
    lang.className = 'memo-cm-code-lang'
    lang.textContent = this.language || 'code'

    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'memo-cm-code-copy'
    btn.textContent = '复制'
    btn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void navigator.clipboard?.writeText(this.code)
      btn.textContent = '已复制 ✓'
      window.setTimeout(() => {
        btn.textContent = '复制'
      }, 1400)
    })

    bar.append(lang, btn)
    return bar
  }

  ignoreEvent() {
    return true
  }
}

export class HiddenFenceWidget extends WidgetType {
  toDOM() {
    const el = document.createElement('span')
    el.setAttribute('aria-hidden', 'true')
    return el
  }
}

export interface PendingDecoration {
  from: number
  to: number
  deco: Decoration
  priority: number
  isReplace?: boolean
}

const CODE_TOKEN_RE =
  /(\/\/.*$|#(?:\s.*|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|if|else|for|while|switch|case|break|async|await|import|export|from|type|interface|class|new|try|catch|throw|default|def|elif|pass|in|not|and|or|fn|pub|struct|enum|impl|select|where|from|join|order|group|insert|update|delete|true|false|null|undefined|None|True|False)\b|\b(?:string|number|boolean|void|unknown|any|Promise|Record|Array|Map|Set|Error)\b|\b\d+(?:\.\d+)?\b)/gm

export function pushCodeSyntaxTokens(lineText: string, lineFrom: number, items: PendingDecoration[]) {
  CODE_TOKEN_RE.lastIndex = 0
  for (const match of lineText.matchAll(CODE_TOKEN_RE)) {
    const token = match[0]
    const start = lineFrom + (match.index ?? 0)
    const end = start + token.length
    let cls = 'memo-tok-keyword'
    if (token.startsWith('//') || token.startsWith('#')) cls = 'memo-tok-comment'
    else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) cls = 'memo-tok-string'
    else if (/^\d/.test(token)) cls = 'memo-tok-number'
    else if (/^(string|number|boolean|void|unknown|any|Promise|Record|Array|Map|Set|Error)$/.test(token))
      cls = 'memo-tok-type'
    items.push({ from: start, to: end, deco: Decoration.mark({ class: cls }), priority: 4 })
  }
}
