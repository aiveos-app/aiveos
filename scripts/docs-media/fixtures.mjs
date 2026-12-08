export const NOW = Date.parse('2026-01-15T02:00:00Z')
export const ROOT = '/demo/aurora-shop'
export const THREAD = 'demo-checkout'
export const TURN = 'demo-turn'
export const BUILD_ROOT = '/demo/aurora-build'
export const BUILD_THREAD = 'demo-build-warning'
export const BUILD_TURN = 'demo-build-turn'
export const CHECKOUT_PREVIEW = `${ROOT}/assets/empty-cart.webp`
export const PROMPT = '修复购物车空列表时的总价显示，补上测试。'
export const INTRO = '问题已定位：空购物车没有初始金额。接下来修复计算逻辑，再运行测试。'
export const RESULT =
  '已修复空购物车总价。\n\n- 空列表返回 `0`，正常订单保持原有计算。\n- 新增空购物车用例，**3 项测试通过**。\n\n[查看源码](src/cart.ts:6) · [预览空购物车](assets/empty-cart.webp)'
export const SOURCE = [
  'export type CartItem = {',
  '  price: number',
  '  quantity: number',
  '}',
  '',
  'export function total(items: CartItem[]) {',
  '  return items.reduce(',
  '    (sum, item) =>',
  '      sum + item.price * item.quantity,',
  '    0,',
  '  )',
  '}',
  '',
].join('\n')
export const DIFF = [
  'diff --git a/src/cart.ts b/src/cart.ts',
  '--- a/src/cart.ts',
  '+++ b/src/cart.ts',
  '@@ -4,8 +4,9 @@',
  ' }',
  ' ',
  ' export function total(items: CartItem[]) {',
  '   return items.reduce(',
  '     (sum, item) =>',
  '-      sum + item.price * item.quantity',
  '+      sum + item.price * item.quantity,',
  '+    0,',
  '   )',
  ' }',
  'diff --git a/src/cart.test.ts b/src/cart.test.ts',
  '--- a/src/cart.test.ts',
  '+++ b/src/cart.test.ts',
  '@@ -1,4 +1,8 @@',
  " import { expect, it } from 'vitest'",
  " import { total } from './cart'",
  ' ',
  "+it('empty cart returns zero', () => {",
  '+  expect(total([])).toBe(0)',
  '+})',
  '+',
  " it('adds item totals', () => {",
].join('\n')
export const providers = [
  { id: 'codex', displayName: 'Codex', model: 'codex-demo' },
  { id: 'claude', displayName: 'Claude Code', model: 'claude-demo' },
  { id: 'opencode', displayName: 'OpenCode', model: 'opencode-demo' },
  { id: 'antigravity', displayName: 'Antigravity', model: 'antigravity-demo' },
].map((p) => ({ ...p, available: true, authenticated: true }))
export const sessions = [
  { id: THREAD, provider: 'codex', title: '修复购物车总价', preview: '空列表显示异常，补上边界测试。', pinned: true },
  {
    id: 'demo-layout',
    provider: 'claude',
    title: '优化商品页移动端布局',
    preview: '正在检查小屏幕下的按钮与间距。',
  },
  { id: 'demo-search', provider: 'opencode', title: '为商品搜索补充测试', preview: '搜索与分页用例已整理。' },
].map((s, index) => ({
  cwd: ROOT,
  projectId: 'aurora-shop',
  model: providers.find((p) => p.id === s.provider).model,
  createdAt: NOW - 3_600_000,
  updatedAt: NOW - index * 300_000,
  status: 'idle',
  needsAttention: false,
  sandbox: 'workspace-write',
  approvalPolicy: 'on-request',
  reasoningEffort: 'medium',
  ...s,
}))
export const buildSession = {
  ...sessions[1],
  id: BUILD_THREAD,
  cwd: BUILD_ROOT,
  projectId: 'aurora-build',
  title: '排查构建告警',
  preview: '正在对照打包日志与上次构建。',
  status: 'working',
}
export const buildTurns = [
  {
    id: BUILD_TURN,
    status: 'inProgress',
    items: [
      { kind: 'message', id: 'build-prompt', role: 'user', text: '看看为什么产物变大了，先定位原因。' },
      {
        kind: 'message',
        id: 'build-response',
        role: 'assistant',
        text: '我在对照本次和上次构建的日志。新增的依赖出现在首屏包里，接下来查看引入位置。',
      },
      {
        kind: 'command',
        id: 'build-analysis',
        command: 'npm run analyze',
        cwd: BUILD_ROOT,
        status: 'running',
        output: '正在比较 2 份构建报告…',
      },
    ],
  },
]
export const approval = {
  requestId: 'demo-approval',
  threadId: THREAD,
  turnId: TURN,
  itemId: 'demo-test',
  type: 'command',
  title: '运行购物车测试',
  detail: 'npm test -- src/cart.test.ts',
  cwd: ROOT,
  reason: '修复已完成，运行测试确认空购物车与正常订单的行为。',
  availableDecisions: ['accept', 'decline', 'cancel'],
}
export const steps = ['定位空购物车问题', '修复计算并补充用例', '运行测试并检查改动']
export const command = {
  kind: 'command',
  id: 'demo-test',
  command: approval.detail,
  cwd: ROOT,
  status: 'done',
  exitCode: 0,
  durationMs: 840,
  output:
    'PASS src/cart.test.ts\n  ✓ empty cart returns zero\n  ✓ adds item totals\n  ✓ supports multiple quantities\n\nTests  3 passed (3)',
}
export const agentProfiles = {
  data: {
    codex: [
      {
        id: 'openai-main',
        name: 'Codex 演示配置',
        baseUrl: 'https://codex.example.invalid/v1',
        model: 'codex-demo',
        models: ['codex-demo'],
        modelContextWindows: { 'codex-demo': 128000 },
        hasApiKey: true,
        active: true,
        updatedAt: NOW,
      },
    ],
    claude: [
      {
        id: 'anthropic-main',
        name: 'Claude 演示配置',
        baseUrl: 'https://claude.example.invalid',
        model: 'claude-demo',
        models: ['claude-demo'],
        hasApiKey: true,
        active: true,
        updatedAt: NOW,
      },
    ],
    opencode: [
      {
        id: 'team-gateway',
        name: 'OpenCode 演示配置',
        baseUrl: 'https://opencode.example.invalid/v1',
        model: 'opencode-demo',
        models: ['opencode-demo'],
        hasApiKey: true,
        active: false,
        updatedAt: NOW,
      },
    ],
  },
  active: { codex: 'openai-main', claude: 'anthropic-main', opencode: null },
}
