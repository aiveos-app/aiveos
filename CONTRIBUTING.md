# 贡献指南

> **English summary**: Use Node.js 24 (`.nvmrc`), run `npm ci` then `npm run dev` (never test against a deployed port `3000` service). Before opening a PR, pass `npm run lint`, `npm run check:arch`, `npm run typecheck`, `npm test`, and `npm run build:all`. Bump `apps/server/package.json` and/or `apps/web/package.json` whenever code changes (docs-only changes do not bump versions).

所有工程准则与交付门禁以 [AI.md](AI.md) 为唯一事实源。

## 开始之前

- **环境**：Node.js 24（见 `.nvmrc`）、npm、Git。
- **本地 Agent（可选）**：按需登录 Codex（`codex login`）、Claude Code（`claude`）、OpenCode（`opencode auth login`）或 Antigravity（`agy acp --login`）。未登录也可开发，仅对应会话无法实际执行回合。
- **严禁触碰 3000 端口的已部署服务**：开发与验证一律使用 `npm run dev`（独立端口段 `5800/5802/6800`）或另指定端口与 `AIVEOS_STATE_DIR`。

## 本地开发

```bash
npm ci
npm run dev            # 后端 5800 · 前端 5802 · Codex app-server 6800
npm run dev:server     # 仅启后端（tsx watch）
npm run dev:web        # 仅启前端（Vite HMR）
```

端口冲突时可整段平移：

```bash
node scripts/dev.mjs --server-port=5900 --codex-port=6901 --web-port=5902
```

多执行机开发直接跑源码：`npm run dev:hub` / `npm run dev:runner`。

## 提交前验证

提交 PR 前必须通过以下门禁：

```bash
npm run lint           # Biome 格式化与静态检查
npm run check:arch     # 架构边界、零循环依赖、文件行数限制
npm run typecheck      # 前后端 TypeScript 严格检查
npm test               # 前后端 Vitest 单元测试
npm run test:deploy    # 安装、升级与打包脚本测试
npm run build:all      # 前后端生产构建
```

改动前端交互时，额外跑浏览器工作台验收：

```bash
npm run test:workbench-browser --workspace=@aiveos/web
```

### 真实环境集成 / 冒烟脚本（不包含在 `npm test`）

| 命令 | 说明与前置条件 |
|---|---|
| `npm run test:coverage` | 输出前后端覆盖率报告 |
| `npm run smoke` / `npm run test:approval` | Codex app-server 协议与审批验证（需已登录 Codex） |
| `npx tsx apps/server/scripts/smoke-claude.ts` | Claude Code SDK 冒烟（需已登录 Claude） |
| `npm run smoke:opencode` | OpenCode 协议冒烟（需已安装 `opencode`） |
| `npm run test:hub -- <PIN>` / `npm run test:terminal -- <PIN>` | 需服务运行中 |
| `npm run test:workbench-hub --workspace=@aiveos/web` | 真实双 Runner Hub 浏览器验收（需已 `build:all`） |

## 关键文档与编码约定

- 工程规范与架构约束：[AI.md](AI.md)
- 系统架构与 Provider 接缝：[docs/architecture.md](docs/architecture.md)（改 Provider 前先读 `apps/server/src/providers/types.ts`）
- 部署与已知限制：[docs/deployment.md](docs/deployment.md) · [docs/limitations.md](docs/limitations.md)
- 代码格式统一使用 Biome（`npm run lint:fix`）；不新增警告，禁用 `@ts-ignore` / `eslint-disable`。
- Windows 脚本约束：`.ps1` 须带 UTF-8 BOM，`.bat` 须为纯 ASCII。

## Pull Request 规范

- **单一主题**：行为改动与纯重构拆分提交；新逻辑配单元测试。
- **版本号规则**（CI 依赖版本号变更触发主分支构建与镜像同步）：
  - 改后端 → 抬 `apps/server/package.json` 末位 `+1`
  - 改前端 → 抬 `apps/web/package.json` 末位 `+1`
  - 改 `packages/protocol` 或两端都改 → 两处均抬
  - 仅改文档 / 注释 → **不抬**
- **不要顺手升级 Codex CLI**：`@openai/codex` 在根 `package.json` 中精确固定，升级必须按 [docs/releasing.md](docs/releasing.md#codex-cli-升级流程) 单独提 PR 验证。
- **保护凭据**：切勿提交 `.aiveos/`、`certs/`、`release/`、`runner-credentials.json` 或真实密钥。

## 安全漏洞报告

请勿在公开 Issue 披露未修复漏洞，详见 [SECURITY.md](SECURITY.md)。
