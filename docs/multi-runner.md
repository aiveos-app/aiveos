# 多执行机（Hub / Runner）

AiveOS 可将**浏览器入口（Hub）**与**实际运行 Agent 的机器（Runner）**解耦：Hub 对外提供统一工作台，各台 Runner 主动连接 Hub，无需公网 IP 或开放入站端口。单机 `npm start` 模式继续可用。

## 架构与连接机制

```mermaid
flowchart LR
  browser["浏览器 / 手机 PWA"] -- "HTTP(S) / WS(S)" --> hub["Hub<br/>认证 · 名单 · 转发 · 推送"]
  browser -. "WebRTC P2P 直连<br/>（可用时自动切换）" .-> runner
  hub -- "Runner 主动连入 WS/WSS" --> runner["Runner 本机私有服务<br/>Codex · Claude · OpenCode · Antigravity<br/>文件 · Git · 预览 · Bots · PTY"]
```

- **数据驻留**：Agent 凭据、代码仓库、会话历史、偏好、图片缓存与 PTY 均留在对应 Runner，不集中上传到 Hub。
- **WebRTC 直连与容错**：工作台先经 Hub 建连，同时在后台探测 WebRTC 直连；直连稳定后会话、终端、常用 API 与大文件上传自动切走 P2P，中断时无缝回落 Hub 转发。已授权直连每 30 秒续期（租约 300 秒），控制通道短暂抖动不影响现有直连；禁用、删除、刷新令牌或登出会撤销授权。
- **查询隔离与恢复**：每台 Runner 的列表/状态查询共享 2 个并发名额（总超时 12 秒），不阻塞消息发送与文件写入。断线后依靠订阅重放、历史拉取与 PTY 屏幕快照恢复（**不保证 exactly-once 或自动重发执行命令**）。

## 快速启动（源码 / 手动）

> 生产环境更推荐使用 [一键安装与升级](quick-install.md)（自带 PM2、开机自启与网页在线升级）。

```bash
npm run build:all
npm run start:hub        # 默认 http://127.0.0.1:5900，自动托管本机 local Runner
```

开发模式直接运行源码：`npm run dev:hub`、`npm run dev:runner`。若搭配 Vite 开发前端，设 `AIVEOS_BACKEND=http://127.0.0.1:5900` 并在 Hub 的 `AIVEOS_PUBLIC_ORIGIN` 加入 Vite 地址。

### 添加远程 Runner

1. **推荐（设置页）**：登录 Hub →「设置 → 执行机器 → 添加执行机」，填名称、选平台，复制一键安装命令（或展开查看 Docker / 手动环境变量）在目标机器执行。令牌仅展示一次，丢失可「刷新令牌」即时吊销旧连接。
2. **命令行（无浏览器 / Hub 已停机时）**：
   ```bash
   node scripts/create-runner.mjs --id=runner-b --name=机器B --file=/path/to/runners.json
   ```
   > Hub 运行中为 `<stateDir>/runners.json` 的唯一写入者，请勿同时手动改文件；挂载 `AIVEOS_RUNNERS_FILE` 时必须可写。
3. **手动启动远程 Runner**：
   ```bash
   export AIVEOS_HUB_URL="wss://hub.example.com"   # 局域网明文可用 ws://<hub-ip>:5900
   export AIVEOS_RUNNER_ID="runner-b"
   export AIVEOS_RUNNER_TOKEN="<连接令牌>"
   npm run start:runner
   ```
   > 同一台机器跑多个 Runner 时，需各自独立端口、状态目录与 Agent 配置目录；私有端口会拒绝 `3000/8788`。

## 统一工作台能力

- **跨机多窗格**：桌面端左侧按 Runner 与项目分组，支持跨机搜索、右键重命名 Runner、最多四分屏与布局记忆、`Ctrl+K`/`⌘K` 命令面板。文件和终端自动跟随当前焦点会话的 Runner。手机端通过顶部执行机选择器切换。
- **交付物审阅与辅助面板**：桌面分屏与手机弹窗支持 Markdown/HTML/计划审阅与划词批注；桌面右侧 Auxiliary 面板集中展示跨机活跃会话、待审批、子代理/Swarm 与后台终端。
- **跨执行机 Bots**：可为 Bot 跨机按会话授权（看状态 / 读对话 / 发消息 / 建会话），在独立隔离目录中通过动态 MCP 协调多机任务。
- **核对改动与提交**：桌面「源代码管理」与手机「文件 → 改动」支持未暂存/已暂存对比、分块暂存、Worktree 管理、多选批量暂存与提交草稿；点击提交框旁星光图标可由 Agent 拟写提交信息（15 分钟内且暂存一致方可一键采用）。

### 应用预览

点击会话/终端里的开发地址或打开「应用预览」（支持输入 `5173/orders`），通过 Hub 签发的限时（30 分钟）隔离沙箱访问目标执行机回环服务；支持固定常用服务、桌面 390/768 并排视口与框选截图反馈给 Agent。

- 仅支持回环 HTTP、静态/模块资源、表单与 Vite HMR（响应体上限 14 MiB、超时 12 秒）。
- 沙箱隔离 Cookie 与浏览器存储，反代需转发 `/api/preview-session`、`/api/preview-app/` 与 `/ws/preview-app/` 并保留 CSP（见 [nginx.example.conf](nginx.example.conf)）。

## 常用环境变量

| 变量 | 默认 / 说明 |
|---|---|
| `PORT` / `AIVEOS_HOST` | Hub 端口默认 `5900`、监听 `0.0.0.0`；Runner 始终回环监听 |
| `AIVEOS_RUNNER_PORT` | Runner 私有 HTTP 端口，默认 `5901` |
| `CODEX_PORT` / `OPENCODE_PORT` | Runner 私有代理端口，默认 `6900` / `6920`（分布式忽略 `CODEX_WS_URL`） |
| `AIVEOS_STATE_DIR` | Hub 默认 `.multi-runner/hub`；独立 Runner 默认 `.multi-runner/runners/<id>` |
| `AIVEOS_WORKDIR` | 初始工作目录，默认运行账户主目录 |
| `AIVEOS_DEFAULT_RUNNER` | 默认启用本机托管 Runner；设为 `off` 仅跑 Hub |
| `AIVEOS_DEFAULT_RUNNER_ID` / `_NAME` / `_STATE_DIR` | 本机默认 Runner 的 ID（`local`）、名称与状态目录 |
| `AIVEOS_RUNNERS_FILE` | 远程 Runner 名单 JSON 路径 |
| `AIVEOS_HUB_URL` | Runner 连接的 Hub 地址（`ws://` 或 `wss://`） |
| `AIVEOS_HUB_TLS` / `_CERT_FILE` / `_KEY_FILE` / `AIVEOS_HUB_CA_FILE` | Hub 原生 TLS 与私有 CA 配置，详见 [hub-tls.md](hub-tls.md) |
| `AIVEOS_PUBLIC_ORIGIN` / `AIVEOS_SECURE_COOKIE` | 允许的浏览器 Origin 白名单（逗号分隔、无尾 `/`）与 HTTPS Cookie 开关 |
| `AIVEOS_RUNNER_MAX_BODY_MB` | 单次转发数据上限，默认 `15` MiB（`1–100` 整数，Hub 与 Runner 须一致） |

## 部署与升级要点

- **升级顺序**：先升级 Hub 并刷新工作台，再在「设置 → 更新」逐台或批量升级远程 Runner。
- **Docker Compose**：Hub 用 `docker compose -f docker-compose.hub.yml up -d --build`，远程 Runner 用 `docker compose -f docker-compose.runner.yml up -d --build`，按需挂载 Agent 配置目录；反代参考 [Caddyfile.multi-runner.example](Caddyfile.multi-runner.example) 与 [nginx.example.conf](nginx.example.conf)。
- **Windows 远程服务**：可运行 `scripts\windows\install-runner-service.bat` 注册 NSSM 服务（卸载用 `nssm remove AiveOSRunner confirm`）。
- **传输约束**：协议 `aiveos-runner-v1`，每 Runner 最多 64 并发 HTTP 与 64 并发 WS，HTTP 默认超时 120 秒；同 ID 仅允许单活连接，断线指数退避重连。Hub 重启不会中断独立远程 Runner 正在运行的任务（但 Runner 重启无法恢复 PTY）。

## 代码入口与验证

| 路径 | 职责 |
|---|---|
| `apps/server/src/distributed/` | `hub.ts` / `hubApp.ts` / `runner.ts` / `bridge.ts` / `tunnel.ts` / `wire.ts` |
| `apps/web/src/lib/runner.ts` | `/r/<runnerId>` 作用域与本地存储隔离 |
| `apps/web/src/components/desktop/DesktopWorkbenchShell.tsx` | 桌面多机分屏工作台 |

浏览器回归验收（需本机 Edge / Chromium）：

```bash
npm run test:workbench-browser --workspace=@aiveos/web
npm run build:all && npm run test:workbench-hub --workspace=@aiveos/web
```

## 后续规划

以下能力**尚未实现**：

- Hub 持久化 SQLite 会话索引与离线只读历史
- 一次性短配对码（当前为设置页展示的一次性连接令牌）
- 执行操作的持久幂等账本、事件序号与断线补发快照
- 独立应用预览域名与通用 WebSocket 转发
- 多用户、资源 ACL、审计与配额
