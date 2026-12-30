import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { RunnerScopeContext } from '../lib/runnerScope'
import Markdown, { MARKDOWN_COMPONENTS, MarkdownLink, MarkdownParagraph } from './Markdown'
import { splitStreamingMarkdown } from './StreamingBlock'

/**
 * These render through the real react-markdown rather than asserting on the
 * link handler alone: its `urlTransform` decides whether a destination reaches
 * the renderer at all, and it is what silently emptied `D:/…` links
 * (`href=""` — no colon before the first slash is a protocol to it) before
 * this component overrode it.
 *
 * An intercepted link is recognised by what it does NOT have: `target="_blank"`
 * is only on the branch that hands the click back to the browser.
 */
const CWD = 'D:\\code\\aidlux\\playbook'

function render(text: string): string {
  return renderToStaticMarkup(<Markdown text={text} cwd={CWD} onOpenFile={() => {}} />)
}

describe('document structure', () => {
  it('shows the YAML header as fields, not as a rule and a paragraph', () => {
    const html = render('---\nname: demo\ntags:\n  - a\n  - b\n---\n# 标题')
    expect(html).toContain('<dt')
    expect(html).toContain('name')
    expect(html).toContain('demo')
    expect(html).not.toContain('<hr')
    expect(html).toContain('<h1>标题</h1>')
  })

  it('leaves a body without frontmatter untabulated', () => {
    expect(render('# 标题\n\n正文')).not.toContain('<dl')
  })

  it('renders only bare breaks in scrollable table cells and keeps other HTML inert', () => {
    const text = [
      '外部<br>正文',
      '',
      '| 配方 | 实测 |',
      '|---|---:|',
      '| `v1`<br>说明 | **A<BR />B** |',
      '| `<br>` | <br onclick="x"> |',
    ].join('\n')
    const html = renderToStaticMarkup(<Markdown text={text} scrollableTables />)
    expect(html).toContain('class="md-table-scroll"')
    expect(html.match(/<br\s*\/?>/g)).toHaveLength(2)
    expect(html).toContain('外部&lt;br&gt;正文')
    expect(html).toContain('<code>&lt;br&gt;</code>')
    expect(html).toContain('&lt;br onclick=')
    expect(html).toContain('text-align:right')
    const normal = render(text)
    expect(normal).not.toContain('md-table-scroll')
    expect(normal).not.toMatch(/<br\s*\/?>/)
  })

  it('shows quoted and Unicode metadata fields', () => {
    const html = render('---\n"title": "Hello"\n标题: 示例\nname: demo\n---\n# Body')
    expect(html).toContain('>title</dt>')
    expect(html).toContain('Hello')
    expect(html).toContain('>标题</dt>')
    expect(html).toContain('示例')
    expect(html).toContain('<h1>Body</h1>')
  })

  it('renders the entire invalid header as escaped YAML above the body', () => {
    const html = render('---\nname: demo\ntags: [broken\nhtml: <script>alert(1)</script>\n---\n# Body')
    expect(html).not.toContain('<dl')
    expect(html).toContain('name: demo\ntags: [broken')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('<h1>Body</h1>')
  })

  it('gives a mermaid block a diagram surface and a source toggle', () => {
    const html = render('```mermaid\ngraph TD\n  A --> B\n```')
    expect(html).toContain('图表绘制中')
    expect(html).toContain('源码')
    expect(html).not.toContain('A --&gt; B')
  })
})

describe('markdown links', () => {
  it('keeps a file reference in the app, href and all', () => {
    const html = render('见 [测试规范](/D:/code/aidlux/playbook/.ai/rules/testing.md:10)')
    expect(html).not.toContain('target="_blank"')
    expect(html).toContain('href="/D:/code/aidlux/playbook/.ai/rules/testing.md:10"')
  })

  it('keeps a schemeless drive path that react-markdown would have blanked', () => {
    const html = render('[CURRENT.md](D:/code/aidlux/playbook/CURRENT.md)')
    expect(html).not.toContain('target="_blank"')
    expect(html).toContain('href="D:/code/aidlux/playbook/CURRENT.md"')
  })

  it('keeps a relative reference in the app', () => {
    const html = render('[testing.md](rules/testing.md)')
    expect(html).not.toContain('target="_blank"')
    expect(html).toContain('href="rules/testing.md"')
  })

  it('opens a sandbox artifact in the app even when the label says download', () => {
    const html = render('[下载报告](sandbox:/mnt/data/report%20%231.html)')
    expect(html).toContain('href="sandbox:/mnt/data/report%20%231.html"')
    expect(html).not.toContain('download=')
    expect(html).not.toContain('target="_blank"')
  })

  it('leaves a sandbox artifact inert without a preview handler', () => {
    const html = renderToStaticMarkup(<Markdown text="[下载报告](sandbox:/mnt/data/report.html)" />)
    expect(html).toContain('下载报告')
    expect(html).not.toContain('href=')
  })

  it('still opens a real link in a new tab, and still drops a javascript: one', () => {
    expect(render('[官网](https://example.com/x)')).toContain('target="_blank"')
    const script = render('[点我](javascript:alert(1))')
    expect(script).not.toContain('javascript:')
    expect(script).toContain('target="_blank"')
  })

  it('leaves a schemeless web link alone', () => {
    expect(render('[docs](example.com/docs)')).toContain('target="_blank"')
  })
})

describe('workspace Markdown images', () => {
  it.each([
    ['./output/playwright/preview/new-small.png', 'D:/code/aidlux/playbook/output/playwright/preview/new-small.png'],
    ['../截图%201.png', 'D:/code/aidlux/截图 1.png'],
    ['D:/work/page.PNG', 'D:/work/page.PNG'],
    ['file:///D:/preview.webp', 'D:/preview.webp'],
    ['/tmp/preview.jpg?v=1#test', '/tmp/preview.jpg'],
  ])('resolves %s through the current runner', (src, path) => {
    const html = renderToStaticMarkup(
      <RunnerScopeContext.Provider value="studio">
        <Markdown cwd={CWD} text={'![截图](' + src + ')'} onOpenFile={() => {}} />
      </RunnerScopeContext.Provider>,
    )
    expect(html).toContain('/r/studio/api/files/image?' + new URLSearchParams({ path }))
    expect(html).toContain('预览图片 截图')
  })
  it('preserves remote images and linked thumbnails', () => {
    expect(render('![remote](https://example.org/a.png)')).toContain('src="https://example.org/a.png"')
    const linked = render('[![thumbnail](./image.png)](./notes.md)')
    expect(linked).toContain('/api/files/image?')
    expect(linked).not.toContain('<button')
    expect(linked).not.toContain('md-actions')
    expect(render('![blocked](javascript:alert.png)')).not.toContain('javascript:')
  })
})

describe('streaming stability', () => {
  it('exposes stable top-level paragraph and link component references', () => {
    expect(MARKDOWN_COMPONENTS.p).toBe(MarkdownParagraph)
    expect(MARKDOWN_COMPONENTS.a).toBe(MarkdownLink)
  })

  it('splits completed markdown blocks from the active streaming tail without breaking open fences', () => {
    const split = splitStreamingMarkdown('First paragraph\n\nSecond paragraph\n\nActive tail')
    expect(split).toEqual({
      stable: 'First paragraph\n\nSecond paragraph',
      tail: 'Active tail',
    })

    // Never split inside an unclosed fenced code block
    const openFence = 'Intro\n\n```ts\nconst a = 1\n\nconst b = 2'
    expect(splitStreamingMarkdown(openFence)).toEqual({
      stable: 'Intro',
      tail: '```ts\nconst a = 1\n\nconst b = 2',
    })

    // Never split inside an unclosed YAML frontmatter block
    const openFrontmatter = '---\nname: demo\n\ndesc: hello'
    expect(splitStreamingMarkdown(openFrontmatter)).toEqual({
      stable: '',
      tail: openFrontmatter,
    })
  })
})
