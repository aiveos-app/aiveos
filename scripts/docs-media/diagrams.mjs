/** Render the product philosophy and Hub architecture diagrams to WebP. */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = fileURLToPath(new URL('../..', import.meta.url))
const output = path.join(root, 'docs/media/webp')
const ink = '#f4f7ff'
const secondary = '#afc0d6'
const quiet = '#8296b5'
const mint = '#68ded1'
const violet = '#acb2ff'
const font = "'Microsoft YaHei', 'Noto Sans CJK SC', 'PingFang SC', Arial, sans-serif"
const logo = fs.readFileSync(path.join(root, 'apps/web/public/icon-192.png')).toString('base64')

function text(x, y, value, size = 24, color = ink, weight = 500, anchor = 'start') {
  return `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${value}</text>`
}

function rect(x, y, w, h, fill, stroke = 'none', radius = 18, sw = 2) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
}

function dot(x, y, r, fill) {
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`
}

function route(d, color = mint, dash = false, bidirectional = false) {
  const marker = color === mint ? 'mint' : 'violet'
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" ${dash ? 'stroke-dasharray="10 12"' : ''} marker-end="url(#arrow-${marker})" ${bidirectional ? `marker-start="url(#arrow-${marker})"` : ''}/>`
}

function panel(x, y, w, h, active = false) {
  return rect(x, y, w, h, active ? 'url(#active)' : 'url(#panel)', active ? '#275960' : '#30415f', 24)
}

function label(x, y, w, value, active = false) {
  return (
    rect(x, y, w, 38, active ? '#1b4548' : '#263650', active ? '#2c6465' : '#3d5372', 19, 1) +
    text(x + w / 2, y + 26, value, 20, active ? mint : secondary, 600, 'middle')
  )
}

function phone(x, y, w = 168, h = 272) {
  const screen =
    rect(0, 0, 168, 272, '#0a1525', '#69c6d0', 28, 3) +
    rect(6, 7, 156, 258, '#111e31', '#384b6a', 23, 1) +
    rect(60, 14, 48, 5, '#425675', 'none', 3) +
    text(16, 53, 'AiveOS', 21, ink, 750) +
    dot(142, 46, 5, mint) +
    rect(15, 65, 138, 64, '#223b56', 'none', 10) +
    text(25, 89, '修复购物车', 15, ink, 650) +
    text(25, 111, '完善计价逻辑', 13, secondary) +
    rect(15, 140, 138, 60, '#20484b', '#34726f', 10, 1) +
    text(25, 163, '✓ Agent 已完成', 13, mint, 650) +
    text(25, 185, 'Tests passed', 13, secondary) +
    rect(15, 210, 138, 34, '#6ad5ce', 'none', 8) +
    text(84, 233, '审查 / Approve', 13, '#102c36', 750, 'middle') +
    rect(62, 253, 44, 4, '#6483a5', 'none', 2)
  return `<g transform="translate(${x} ${y}) scale(${w / 168} ${h / 272})">${screen}</g>`
}

function laptop(x, y, w = 325) {
  const code =
    rect(20, 0, 285, 186, '#091524', '#8096c4', 16, 3) +
    rect(33, 13, 259, 24, '#28384f', 'none', 5) +
    dot(45, 25, 4, '#e599a2') +
    dot(57, 25, 4, '#e7bf87') +
    dot(69, 25, 4, mint) +
    [
      [50, 55, 58, '#8aa1bf'],
      [50, 76, 118, '#80b9df'],
      [73, 96, 155, violet],
      [73, 116, 99, mint],
      [73, 136, 175, '#7896d1'],
      [50, 155, 135, '#8aa1bf'],
    ]
      .map(([cx, cy, length, color]) => rect(cx, cy, length, 7, color, 'none', 4))
      .join('') +
    rect(0, 186, 325, 14, '#8499bd', 'none', 5) +
    rect(128, 186, 69, 6, '#344d73', 'none', 2)
  return `<g transform="translate(${x} ${y}) scale(${w / 325})">${code}</g>`
}

function server(x, y, w = 230, h = 210) {
  const slots = [0, 1, 2]
    .map((index) => {
      const yy = 13 + index * 62
      return (
        rect(13, yy, 204, 48, '#233e54', '#35586c', 9, 1) +
        dot(31, yy + 24, 7, mint) +
        rect(51, yy + 14, 112, 6, '#7393b0', 'none', 3) +
        rect(51, yy + 28, 83, 5, '#41667e', 'none', 3)
      )
    })
    .join('')
  return `<g transform="translate(${x} ${y}) scale(${w / 230} ${h / 210})">${rect(0, 0, 230, 210, '#112739', '#487a95', 17)}${slots}</g>`
}

function brand() {
  return (
    rect(84, 52, 52, 52, '#171d33', '#424e83', 12, 1) +
    `<image href="data:image/png;base64,${logo}" x="87" y="55" width="46" height="46"/>` +
    text(151, 88, 'AiveOS 灵舵', 29, ink, 750)
  )
}

function frame(width, height, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${font}">
  <defs>
    <linearGradient id="bg" x2="1" y2="1"><stop stop-color="#091321"/><stop offset="1" stop-color="#101629"/></linearGradient>
    <radialGradient id="glow"><stop stop-color="#3a597c" stop-opacity=".27"/><stop offset="1" stop-color="#0b1727" stop-opacity="0"/></radialGradient>
    <linearGradient id="panel" x2="1" y2="1"><stop stop-color="#1c2b42"/><stop offset="1" stop-color="#121e33"/></linearGradient>
    <linearGradient id="active" x2="1" y2="1"><stop stop-color="#183e47"/><stop offset="1" stop-color="#142c3a"/></linearGradient>
    <pattern id="grid" width="44" height="44" patternUnits="userSpaceOnUse"><path d="M 44 0 H 0 V 44" fill="none" stroke="#27384c" stroke-width="1" opacity=".21"/></pattern>
    <pattern id="dots" width="23" height="23" patternUnits="userSpaceOnUse"><circle cx="11" cy="11" r="1.3" fill="#47657e" opacity=".24"/></pattern>
    <marker id="arrow-mint" markerWidth="4.8" markerHeight="4.8" refX="4" refY="2.4" orient="auto-start-reverse"><path d="M0 0L4.8 2.4L0 4.8Z" fill="${mint}"/></marker>
    <marker id="arrow-violet" markerWidth="4.8" markerHeight="4.8" refX="4" refY="2.4" orient="auto-start-reverse"><path d="M0 0L4.8 2.4L0 4.8Z" fill="${violet}"/></marker>
  </defs>
  ${rect(0, 0, width, height, 'url(#bg)', 'none', 0)}
  <ellipse cx="${width - 280}" cy="70" rx="550" ry="300" fill="url(#glow)"/>
  <ellipse cx="120" cy="${height}" rx="470" ry="220" fill="url(#glow)" opacity=".6"/>
  ${rect(0, 0, width, height, 'url(#grid)', 'none', 0)}
  ${body}</svg>`
}

function shift(number, category, title, description, diagram, conclusion) {
  return frame(
    1600,
    900,
    brand() +
      text(1516, 86, 'CODE ANYWHERE. BUILD ANYTIME.', 19, quiet, 650, 'end') +
      text(84, 166, `SHIFT ${number}  /  ${category}`, 22, mint, 750) +
      text(84, 237, title, 62, ink, 750) +
      text(84, 286, description, 26, secondary) +
      rect(84, 316, 1432, 470, '#111e30', '#304660', 26) +
      rect(84, 316, 1432, 470, 'url(#dots)', 'none', 26) +
      diagram +
      dot(94, 846, 5, mint) +
      text(114, 854, conclusion, 22, secondary),
  )
}

function twoPanels(left, right) {
  return panel(108, 340, 630, 422) + panel(862, 340, 630, 422, true) + route('M760 551H836', mint, true) + left + right
}

const diagrams = new Map()

diagrams.set(
  'aiveos-shift-01-mobile-first.webp',
  shift(
    '01',
    'DESKTOP-FIRST → MOBILE-FIRST',
    '从桌面中心，到移动优先',
    '手机负责控制，PC / Server 负责代码、工具与执行环境。',
    twoPanels(
      text(138, 391, 'PAST / DESKTOP-FIRST', 24, secondary, 700) +
        text(138, 426, '人、工具与环境绑定在电脑前', 23, quiet) +
        laptop(228, 455, 390) +
        label(164, 711, 168, '固定地点') +
        label(343, 711, 168, 'IDE 操作') +
        label(522, 711, 168, '持续在场'),
      text(892, 391, 'NOW / MOBILE-FIRST', 24, mint, 700) +
        text(892, 426, '手机交互 · 远端 Agent 执行', 23, secondary) +
        phone(912, 449, 158, 256) +
        route('M1086 574 Q1158 502 1212 555', mint, true) +
        server(1228, 484, 224, 205) +
        text(1340, 465, 'PC / SERVER', 18, mint, 700, 'middle') +
        label(902, 711, 171, '随时介入', true) +
        label(1085, 711, 171, '远程反馈', true) +
        label(1268, 711, 171, '持续执行', true),
    ),
    '手机是 AI 开发协作的入口，执行环境持续留在电脑或服务器。',
  ),
)

diagrams.set(
  'aiveos-shift-02-direct-ai.webp',
  shift(
    '02',
    'WRITE CODE → DIRECT AI',
    '从编写代码，到指挥 AI',
    '开发者负责目标、上下文、关键决策与验收，Agent 负责具体实现。',
    twoPanels(
      text(138, 391, 'PAST / WRITE THE CODE', 24, secondary, 700) +
        text(138, 426, '开发者亲自实现、调试、测试', 23, quiet) +
        laptop(228, 455, 390) +
        label(164, 711, 168, '编写代码') +
        label(343, 711, 168, '调试问题') +
        label(522, 711, 168, '运行测试'),
      text(892, 391, 'NOW / DIRECT THE AGENT', 24, mint, 700) +
        text(892, 426, '开发者定义目标、决策并验收', 23, secondary) +
        rect(899, 469, 206, 100, '#254755', '#3a6877', 18) +
        dot(931, 499, 13, mint) +
        text(953, 506, '目标 / 上下文', 21, ink, 700) +
        text(920, 543, '任务与数据约束', 19, secondary) +
        route('M1118 519H1148') +
        rect(1160, 455, 307, 128, '#19484d', '#4cb5ae', 18) +
        text(1313, 490, 'AI Coding Agent', 23, mint, 750, 'middle') +
        text(1313, 524, '理解项目 · 执行任务', 21, ink, 650, 'middle') +
        text(1313, 554, 'Codex / Claude Code / OpenCode', 17, secondary, 500, 'middle') +
        route('M1313 586V609') +
        [
          ['修改代码', 'EDIT'],
          ['运行测试', 'TEST'],
          ['修复问题', 'FIX'],
        ]
          .map(([name, en], index) => {
            const x = 898 + index * 191
            return (
              rect(x, 620, 176, 72, '#244350', '#3a6473', 12) +
              text(x + 88, 650, name, 21, ink, 700, 'middle') +
              text(x + 88, 676, en, 15, mint, 650, 'middle')
            )
          })
          .join('') +
        `<path d="M1270 701V714H998V703" stroke="${mint}" stroke-width="3" stroke-dasharray="6 6" fill="none"/>` +
        text(1180, 746, '审查 Diff / 审批 / 验收 / 继续指导', 21, mint, 650, 'middle'),
    ),
    '从手动执行每一步，转向表达意图、持续指导与审查 AI。',
  ),
)

diagrams.set(
  'aiveos-shift-03-incremental.webp',
  shift(
    '03',
    'CONTINUOUS SESSION → INCREMENTAL COLLABORATION',
    '从连续会话，到增量协作',
    '利用多个短时间窗口提供指令和反馈，让 Agent 在间隙持续推进。',
    panel(108, 340, 1384, 200) +
      text(138, 391, 'BEFORE / CONTINUOUS SESSION', 24, secondary, 700) +
      text(138, 426, '需要完整、连续的专注时间', 23, quiet) +
      `<path d="M300 460H1397" stroke="#536f99" stroke-width="3" stroke-dasharray="10 9"/>` +
      rect(383, 439, 662, 51, '#46638e', '#6380af', 13) +
      text(714, 471, '开发者持续在电脑前 · 编码 / 调试 / 测试', 22, ink, 650, 'middle') +
      text(300, 514, '09:00', 19, secondary, 600, 'middle') +
      text(1044, 514, '12:00', 19, secondary, 600, 'middle') +
      text(1374, 514, '离开电脑 → 暂停', 21, '#e1a7a9', 600, 'end') +
      panel(108, 558, 1384, 204, true) +
      text(138, 606, 'AFTER / INCREMENTAL COLLABORATION', 24, mint, 700) +
      text(138, 640, '人随时介入，Agent 持续推进', 23, secondary) +
      rect(300, 652, 1102, 44, '#1e5559', '#327d7c', 12) +
      text(850, 681, 'AGENT     实现任务 → 运行测试 → 修复问题 → 等待审批 → 继续推进', 21, mint, 650, 'middle') +
      [
        ['发起任务', '08:30', 393],
        ['审查改动', '12:15', 855],
        ['确认结果', '19:40', 1260],
      ]
        .map(
          ([name, time, cx]) =>
            `<path d="M${cx} 696V710" stroke="${violet}" stroke-width="3" stroke-dasharray="6 5"/>` +
            rect(cx - 100, 707, 200, 40, '#2d3f69', '#6476b2', 10) +
            text(cx, 733, `${time}  ${name}`, 20, ink, 650, 'middle'),
        )
        .join(''),
    '人的决策在离散时间窗口发生，AI 可以持续执行推进。',
  ),
)

function hubDiagram(large = false) {
  const offset = large ? 68 : 0
  const phoneX = 177 + offset
  const hubX = 575 + offset
  const runnerX = 1145 + offset
  const hubWidth = large ? 460 : 405
  const runnerWidth = large ? 430 : 320
  const centerY = 551
  const runnerY = [397, 519, 641]
  const locations = large
    ? ['本地电脑 · Windows / Linux / macOS', '开发服务器 · NAS', '远程设备 · 家庭主机']
    : ['Local PC · Project A', 'Dev Server · Project B', 'Remote Host · Project C']
  return (
    text(phoneX + 83, 379, 'CONTROL / 移动控制', 21, secondary, 700, 'middle') +
    phone(phoneX, 416, 168, 272) +
    text(phoneX + 83, 728, 'Mobile Client / PWA', 21, secondary, 650, 'middle') +
    (large ? text(phoneX + 83, 756, '对话 · 审批 · Diff · 终端', 19, secondary, 500, 'middle') : '') +
    text(hubX + hubWidth / 2, 379, 'HUB / ORCHESTRATION', 21, mint, 700, 'middle') +
    route(`M${phoneX + 184} ${centerY - 9} H${hubX - 22}`, violet, true) +
    route(`M${hubX - 22} ${centerY + 14} H${phoneX + 184}`, mint, true) +
    text((phoneX + 184 + hubX - 22) / 2, 523, 'HTTPS / WSS', 20, secondary, 650, 'middle') +
    text((phoneX + 184 + hubX - 22) / 2, 591, '流式结果 / Diff', 19, mint, 600, 'middle') +
    panel(hubX, 414, hubWidth, 282, true) +
    rect(hubX + 22, 435, hubWidth - 44, 54, '#1f5357', '#347879', 14) +
    text(hubX + hubWidth / 2, 470, 'AiveOS Hub', 32, ink, 750, 'middle') +
    text(hubX + 30, 530, '统一入口 · 用户登录', 25, mint, 650) +
    text(hubX + 30, 566, '路由 · 会话 · 权限 · 状态', 24, ink, 600) +
    rect(hubX + 26, 590, hubWidth - 52, 64, '#1e4854', '#356778', 13) +
    dot(hubX + 46, 622, 6, mint) +
    text(hubX + 63, 629, 'Active Runners', 24, secondary, 650) +
    rect(hubX + hubWidth - 108, 605, 64, 34, '#2c6a68', 'none', 17) +
    text(hubX + hubWidth - 76, 629, '03', 22, mint, 750, 'middle') +
    text(hubX + hubWidth / 2, 681, '统一切换执行环境', 19, secondary, 600, 'middle') +
    text(runnerX + runnerWidth / 2, 379, 'RUNNERS / WORKSPACES', 21, secondary, 700, 'middle') +
    locations
      .map((location, index) => {
        const y = runnerY[index]
        return (
          route(
            `M${runnerX - 14} ${y + 47} C${runnerX - 78} ${y + 47} ${hubX + hubWidth + 98} 550 ${hubX + hubWidth + 13} 550`,
            mint,
            true,
          ) +
          panel(runnerX, y, runnerWidth, 98) +
          rect(runnerX + 16, y + 19, 54, 60, '#2b4a62', '#446d87', 10) +
          rect(runnerX + 25, y + 31, 35, 9, '#8cb7d0', 'none', 4) +
          dot(runnerX + 31, y + 54, 4, mint) +
          rect(runnerX + 40, y + 51, 17, 5, '#6e94ad', 'none', 2) +
          text(runnerX + 88, y + 40, `RUNNER 0${index + 1}`, 22, ink, 700) +
          text(runnerX + 88, y + 72, location, 19, secondary)
        )
      })
      .join('') +
    text(runnerX + runnerWidth / 2, 759, 'Runner 主动连接 Hub', 20, mint, 650, 'middle')
  )
}

diagrams.set(
  'aiveos-shift-04-distributed.webp',
  shift(
    '04',
    'SINGLE DEVICE → DISTRIBUTED WORKSPACE',
    '从单机环境，到分布式工作空间',
    'Hub 汇总多个 Runner，手机统一控制，在工作空间之间自由切换。',
    hubDiagram(),
    '一个移动入口连接多个真实执行环境。',
  ),
)

diagrams.set(
  'AiveOSHubRunner.webp',
  frame(
    1754,
    897,
    brand() +
      text(1670, 86, 'CODE ANYWHERE. BUILD ANYTIME.', 19, quiet, 650, 'end') +
      text(84, 178, 'AiveOS Hub 与多 Runner 架构', 59, ink, 750) +
      text(84, 229, '面向 AI 编程的移动控制平台 · 统一管理多个开发环境', 26, secondary) +
      rect(84, 264, 1586, 509, '#111e30', '#304660', 26) +
      rect(84, 264, 1586, 509, 'url(#dots)', 'none', 26) +
      `<g transform="translate(0 -31)">${hubDiagram(true)}</g>` +
      rect(84, 795, 1586, 65, '#17283e', '#425b83', 20) +
      text(118, 835, 'AI 编程代理', 23, mint, 700) +
      text(330, 835, 'Codex', 25, ink, 700) +
      text(510, 835, 'Claude Code', 25, ink, 700) +
      text(760, 835, 'OpenCode', 25, ink, 700) +
      text(1635, 835, '多设备统一连接 · 安全请求中转 · 轻量部署', 22, secondary, 650, 'end'),
  ),
)

const browserPath =
  process.env.AIVEOS_DEMO_BROWSER ??
  (process.platform === 'win32' && fs.existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    : undefined)
const browser = await chromium.launch({ headless: true, ...(browserPath ? { executablePath: browserPath } : {}) })
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-diagrams-'))
try {
  fs.mkdirSync(output, { recursive: true })
  for (const [name, svg] of diagrams) {
    const width = name === 'AiveOSHubRunner.webp' ? 1754 : 1600
    const height = name === 'AiveOSHubRunner.webp' ? 897 : 900
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
    await page.setContent(
      `<html lang="zh-CN"><meta charset="UTF-8"><style>body{margin:0;overflow:hidden}svg{display:block}</style>${svg}</html>`,
    )
    await page.evaluate(() => document.fonts.ready)
    const png = path.join(temp, `${name}.png`)
    await page.screenshot({ path: png })
    await page.close()
    const converted = spawnSync(
      process.env.AIVEOS_FFMPEG || 'ffmpeg',
      ['-y', '-loglevel', 'error', '-i', png, '-c:v', 'libwebp', '-quality', '94', path.join(output, name)],
      { encoding: 'utf8', windowsHide: true },
    )
    if (converted.status !== 0) throw new Error(converted.error?.message ?? converted.stderr)
    console.log(`Rendered ${name}`)
  }
} finally {
  await browser.close()
  fs.rmSync(temp, { recursive: true, force: true })
}
