/** Real browser regression checks for Markdown streaming and Mermaid effects. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const reportName = 'evaluation report #1.html'
const reportPath = '/mnt/data/' + reportName
const report = '<!doctype html><title>Evaluation report</title><h1>Evaluation report</h1>'
let downloadRequests = 0

const entry = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import Markdown from '/src/components/Markdown.tsx';
import FileViewer from '/src/components/FileViewer.tsx';
import {RunnerScopeContext} from '/src/lib/runnerScope.ts';
import '/src/styles.css';
import mermaid from 'mermaid';
window.renderCalls = [];
const original = mermaid.render.bind(mermaid);
mermaid.render = (id, code, ...rest) => {
  window.renderCalls.push({id, code});
  return original(id, code, ...rest);
};
const root = createRoot(document.getElementById('root'));
function Fixture({text}) {
  const [file, setFile] = React.useState(null);
  return React.createElement(React.Fragment, null,
    React.createElement(Markdown, {text, onOpenFile: setFile}),
    file && React.createElement(FileViewer, {file, onClose: () => setFile(null)}),
  );
}
window.renderMarkdown = (text, runner) => flushSync(() => root.render(
  React.createElement(RunnerScopeContext.Provider, {value: runner}, React.createElement(Fixture, {text, key: runner})),
));
`

const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { host: '127.0.0.1', port: 5173, strictPort: false, open: false },
  plugins: [
    {
      name: 'markdown-browser-check',
      resolveId(id) {
        if (id === '/__markdown-entry.js') return '\0markdown-browser-entry'
      },
      load(id) {
        if (id === '\0markdown-browser-entry') return entry
      },
      configureServer(vite) {
        vite.middlewares.use('/r/studio/api/files/content', (req, res) => {
          if (new URL(req.url, 'http://localhost').searchParams.get('path') !== reportPath) {
            res.statusCode = 404
            return res.end()
          }
          res.setHeader('Content-Type', 'application/json')
          res.end(
            JSON.stringify({ path: reportPath, text: report, truncated: false, bytes: Buffer.byteLength(report) }),
          )
        })
        vite.middlewares.use('/r/studio/api/files/download', (req, res) => {
          downloadRequests++
          if (new URL(req.url, 'http://localhost').searchParams.get('path') !== reportPath) {
            res.statusCode = 404
            return res.end()
          }
          res.setHeader('Content-Type', 'application/octet-stream')
          res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(reportName)}`)
          res.end(report)
        })
        vite.middlewares.use('/__markdown-check', async (_req, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(
            await vite.transformIndexHtml(
              '/__markdown-check',
              '<html><div id="root"></div><script type="module" src="/__markdown-entry.js"></script></html>',
            ),
          )
        })
      },
    },
  ],
})

let browser
try {
  await server.listen()
  const executablePath = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  ].find(existsSync)
  // Other platforms use Playwright's installed Chromium.
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__markdown-check`)
  await page.waitForFunction(() => typeof window.renderMarkdown === 'function')

  const render = (text, runner = '') =>
    page.evaluate(({ text, runner }) => window.renderMarkdown(text, runner), { text, runner })
  const diagram = '```mermaid\ngraph TD\n  A --> B\n```'
  const svg = page.locator('#root svg[id^="vm-mermaid-"]')
  await render(diagram)
  await svg.waitFor()
  const originalId = await svg.getAttribute('id')
  for (let i = 0; i < 8; i++) await render(`${diagram}\n\nAppended text ${i}`)
  assert.equal(await svg.getAttribute('id'), originalId, 'unchanged diagrams must retain their SVG')
  assert.equal(await page.evaluate(() => window.renderCalls.length), 1, 'appending prose must not draw again')

  const source = page.getByRole('button', { name: '源码', exact: true })
  await source.click()
  await render(`${diagram}\n\nMore streamed text`)
  assert.equal(await page.locator('#root pre').count(), 1, 'source mode must survive streaming updates')
  assert.equal(await svg.count(), 0)
  await page.getByRole('button', { name: '图表', exact: true }).click()
  await svg.waitFor()

  const beforeChange = await page.evaluate(() => window.renderCalls.length)
  await render(diagram.replace('A --> B', 'A --> C'))
  await page.waitForFunction(() => {
    const labels = document.querySelector('#root svg[id^="vm-mermaid-"] .nodes')
    return labels?.textContent?.includes('C')
  })
  assert.equal(await page.evaluate(() => window.renderCalls.length), beforeChange + 1, 'changed diagrams must redraw')

  await render('```mermaid\nnot a valid diagram\n```')
  await page.getByText('图表渲染失败', { exact: true }).waitFor()
  await page.getByRole('button', { name: '源码', exact: true }).click()
  assert.equal(await page.locator('#root pre code').textContent(), 'not a valid diagram')
  assert.equal(
    await page.locator('body > div[id^="dvm-mermaid-"]').count(),
    0,
    'parse errors must clean up temporary SVGs',
  )
  await render(diagram)
  await page.getByRole('button', { name: '图表', exact: true }).click()
  await svg.waitFor()

  await render('---\n"title": "Hello"\n标题: 示例\nname: demo\n---\n# Body')
  assert.deepEqual(await page.locator('#root dt').allTextContents(), ['title', '标题', 'name'])
  await render('---\nname: demo\ntags: [broken\n---\n# Body')
  assert.equal(await page.locator('#root pre code').textContent(), 'name: demo\ntags: [broken')
  assert.equal(await page.locator('#root h1').textContent(), 'Body')

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined })
    const target = document.createElement('textarea')
    target.id = 'fixture-paste-target'
    document.body.append(target)
  })
  const code = 'const first = 1\nconst second = first + 1'
  await render(`\`\`\`js\n${code}\n\`\`\``)
  await page.getByRole('button', { name: '复制', exact: true }).click()
  await page.getByRole('button', { name: '已复制', exact: true }).waitFor()
  const pasteTarget = page.locator('#fixture-paste-target')
  await pasteTarget.press('ControlOrMeta+v')
  assert.equal(await pasteTarget.inputValue(), code)
  await page.evaluate(() => {
    document.execCommand = () => false
  })
  await page.getByRole('button', { name: /^(已复制|复制)$/ }).click()
  await page.getByRole('button', { name: '复制失败，请重试', exact: true }).waitFor()

  let downloads = 0
  page.on('download', () => downloads++)
  await render(`[下载评测报告（HTML）](sandbox:/mnt/data/${encodeURIComponent(reportName)})`, 'studio')
  await page.getByRole('link', { name: '下载评测报告（HTML）', exact: true }).click()
  const viewer = page.getByRole('dialog', { name: reportName })
  const frame = viewer.locator('iframe')
  await frame.contentFrame().getByRole('heading', { name: 'Evaluation report' }).waitFor()
  assert.equal(await frame.getAttribute('sandbox'), 'allow-scripts allow-forms')
  assert.equal(downloadRequests, 0, 'opening a preview must not request an attachment')
  assert.equal(downloads, 0, 'opening a preview must not start a download')

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    viewer.getByRole('link', { name: '下载文件', exact: true }).click(),
  ])
  assert.equal(download.suggestedFilename(), reportName)
  assert.equal(readFileSync(await download.path(), 'utf8'), report)
  assert.equal(downloadRequests, 1)
  await viewer.getByRole('button', { name: '关闭', exact: true }).click()

  await render('[下载已移除报告](sandbox:/mnt/data/missing.html)', 'studio')
  await page.getByRole('link', { name: '下载已移除报告', exact: true }).click()
  await page.getByRole('dialog').getByRole('alert').getByText('文件或目录不存在，可能已被移动或删除。').waitFor()
  assert.equal(downloadRequests, 1, 'a missing preview must not fall back to a download')

  assert.deepEqual(errors, [], 'no uncaught browser errors')
  console.log('PASS: Mermaid streaming, YAML headers, clipboard fallback and sandbox artifact preview and download')
} finally {
  await browser?.close()
  await server.close()
}
