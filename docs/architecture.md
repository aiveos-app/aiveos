# 架构

本文提供 AiveOS 的整体架构与核心数据流地图。工程规范与交付门禁见 [AI.md](../AI.md)。

## 总体拓扑

AiveOS 支持**单机模式**（`apps/server/src/index.ts`）与**多执行机模式**（Hub + 多个 Runner，详见 [multi-runner.md](multi-runner.md)）：

```mermaid
flowchart LR
  browser["浏览器 / 手机 PWA<br/>React 19 + Zustand"] -- "HTTP(S) / WS(S)<br/>PIN → JWT Cookie" --> hub["Hub / 单机服务端<br/>Fastify"]
  browser -. "WebRTC P2P 直连<br/>（可用时自动切换）" .-> runner
  hub -- "Runner 主动连入 WS/WSS" --> runner["执行机 Runner<br/>本机私有服务"]
  runner -- "JSON-RPC over WS" --> codex["Codex app-server"]
  runner -- "Agent SDK query()" --> claude["Claude Code CLI"]
  runner -- "HTTP + SSE (v2)" --> opencode["OpenCode serve"]
  runner -- "ACP over stdio" --> agy["Antigravity (agy)"]
  runner -- "node-pty" --> shell["持久终端 PTY"]
  runner -- "读写 / Git / 预览代理" --> workspace["执行机工作区"]
```

- **单机模式**直接运行一套 Fastify 服务，对外提供 Web 静态资源、认证与全部执行 API。
- **多执行机模式**由 Hub 负责登录鉴权、Runner 名单、Web Push 推送与 `/r/<runnerId>/...` 隧道转发；真正运行 Agent、读写文件、托管 PTY 与保存会话历史都在各自的 Runner 上完成。

## 后端模块地图（`apps/server/src`）

| 目录 | 职责 |
|---|---|
| `providers/` | 统一 `AgentProvider` 抽象、会话路由表（`registry.ts`）、模型/探针缓存、会话偏好/颜色/收藏/未读 |
| `codex/` `claude/` `opencode/` `antigravity/` | 四大 Agent 的具体适配，各自产出归一化 `AgentEvent` |
| `conversations/` | 跨代理统一会话（SQLite），支持在同一会话内切换 Agent 与发送队列管理 |
| `bots/` | 跨执行机 Bots：隔离工作区（独立 `.git`）、细粒度授权与单会话动态 MCP 注入 |
| `distributed/` | Hub/Runner 隧道协议（`wire.ts`/`tunnel.ts`/`bridge.ts`）、WebRTC 直连与 Hosted 传输 |
| `files/` | 工作区浏览、文本读写（`rev` 乐观锁）、新建/重命名/移动/删除、断点续传、Git 与 Worktree |
| `routes/` `ws/` | 与具体 Provider 无关的 HTTP/WS 入口、终端 PTY 会话、隔离应用预览网关 |
| `memos/` | Hub 备忘录服务、会话解锁、加密存储、增量同步与备份 |
| `memory/` | 可选的 AiveMemory 记忆中心接入（采集出站队列、首轮召回、MCP 转发） |
| `push/` | 零依赖 VAPID + Web Push 加密投递与 Hub/Runner 通知事件聚合 |
| `agents/` | 运行时包更新、自定义供应商配置、网络代理与各 Agent 全局设置管理 |
| `images/` `auth/` `http/` `bootstrap/` | 内容寻址图片缓存、PIN/JWT/Origin 安全校验、Brotli/Gzip 压缩与启动装配 |

> 层级边界由 `npm run check:arch` 强制校验：`routes/`、`ws/`、`distributed/` 禁止直接导入具体 Provider 目录；全仓生产文件 `≤ 500` 行、零循环依赖。

## Provider 接缝与四大代理

`apps/server/src/providers/types.ts` 中的 `AgentProvider` 是唯一抽象，上层路由、WebSocket 与前端均不感知具体代理的私有协议。新增 Provider 只需实现接口并在 `apps/server/src/bootstrap/providers.ts` 注册。

| 维度 | Codex | Claude Code | OpenCode | Antigravity (`agy`) |
|---|---|---|---|---|
| 传输协议 | 常驻 `app-server`（JSON-RPC over WS） | `@anthropic-ai/claude-agent-sdk` `query()` | HTTP + SSE（v2 API） | ACP（`@agentclientprotocol/sdk`） |
| 进程形态 | 单常驻进程复用（占端口） | 每回合独立子进程（不占端口） | 优先 attach 已有服务，否则私有 `serve` | 按需管理会话进程（不占端口） |
| 回合中插话 | 原生 `turn/steer` | 保持 stdin 打开流式注入 | `prompt { delivery: 'steer' }` | 原生中断/续接 |
| 历史来源 | app-server rollout（只读） | `~/.claude/projects/**` JSONL（只读） | `opencode.db` / service | 本地 ACP 会话记录（只读） |

- **为什么 Codex 必须经后端代理**：`codex app-server` 会拒绝带 `Origin` 头的浏览器 WS 握手，只能由 Node 后端作为 WS 客户端连接；同时不选用 `codex exec --json` 是为了保留逐字流式 delta。
- **会话路由**：`providers/registry.ts` 维护 `sessionId → providerId` 反查表；`registry.default` 为首个注册的 Codex。`GET /api/sessions` 传 `?provider=all` 时聚合全部 Provider 并与跨代理统一会话合并。
- **审批广播**：审批按 `requestId → providerId` 映射转发，`approval.requested` 与 `approval.resolved` 成对广播。

## 前端架构（`apps/web/src`）

- **唯一协议契约**：前后端共享 `packages/protocol/src/events.ts`（`AgentEvent`）与 `dto/`，前端绝不直接依赖后端或 CLI 私有格式。
- **双端形态**：桌面端采用多窗格分屏工作台（`components/desktop/`），支持会话、源码/媒体预览、Git 改动、应用预览、Artifact 交付物审阅与右侧 Auxiliary 辅助面板（总览、子代理/Swarm、后台终端）；移动端采用底部导航 + 执行机切换器，共用同一套状态与 API 层。
- **高性能流式渲染**：
  - `lib/store.ts` 在模块级缓冲流式 delta，按 `requestAnimationFrame`（后台标签页降级 50ms）合批刷新；`item.completed` 为权威帧，覆盖对应缓冲。
  - `lib/ws.ts` 负责自动重连与订阅重放；刷新页面不影响后端执行。
  - 路由与重型视图按需 `React.lazy` 拆分；`vite.config.ts` 将 React / Radix / Markdown / xterm 独立分包，代码高亮运行在共享 Worker 中。
- **分层约束**：`components/` 禁止反向导入 `pages/`；页面状态（滚动位置、分页锚点）放在模块或 Store 作用域，切换视图不丢失。

## 备忘录加密与会话隔离

单机服务和 Hub 在 `memos/community.ts` 中装配备忘录服务。独立 Runner 不注册这些路由。自建 Hub 只有一份保险库，所有入口使用同一套客户端加密格式。执行机、项目和对话是加密的分类信息，切换执行机不切换保险库，也不会授予执行机访问权限。

| 入口 | 浏览器行为 |
| --- | --- |
| HTTPS 或本机回环地址 | 检查安全上下文和 Web Crypto 能力，在浏览器内加解密 |
| 局域网或公网 HTTP | Hub 和浏览器确认使用远程 HTTP。输入口令或恢复密钥前提示风险，用户确认后才使用兼容加密库。仅在内存中缓存，重新锁定后需要再次确认 |
| 远程请求冒用回环地址、来源不符、缺少安全随机数或计算能力 | 禁用备忘录，工作台其他功能不受影响 |

局域网和公网 HTTP 访问均使用同一套 AES-256-GCM 密文格式。HTTP 无法验证网页来源。网络中的人可以替换页面脚本，窃取登录凭据、保险库口令或密钥，从而读取同一 Hub 里的全部备忘录。用户需自行评估风险，尤其是通过公网访问时。建议使用可信 HTTPS。若使用反向代理，只在外部无法直连后端且代理会覆盖转发头时启用 `AIVEOS_TRUST_PROXY`。浏览器端加密依赖可信的前端代码。

- 共享入口 `@aiveos/server/memos` 提供 `registerMemoRoutes(app, resolve)`。宿主验证登录，提供账号标识、登录会话及到期时间、账号专属的 `MemoStore` 和连接策略。启用 PIN 时使用已验证的 JWT `sid`，关闭 PIN 时为浏览器签发独立的 HttpOnly 签名 Cookie。
- 浏览器生成 256 位随机主密钥和 P-256 签名密钥。独立 Worker 使用 Argon2id（64 MiB、3 轮、并行度 4）从口令和随机盐派生包装密钥。口令密钥和随机恢复密钥分别使用 AES-256-GCM 封装主密钥与签名私钥。只上传公钥、封装后的密钥和密文。修改或恢复口令时重新封装主密钥，替换签名密钥和恢复密钥，并撤销其他会话。旧备份和已下载副本无法追溯撤销。
- 每次解锁用签名响应绑定当前保险库、登录和密钥版本的一次性挑战，有效期 60 秒。每个保险库最多保留 64 份授权。锁定、登出和超时撤销当前授权，退出所有会话或重启后全部撤销。即使标签页共享 Cookie，每个页面也需要独立取得解密密钥。
- 正文和摘要分开加密。标题、标签、路径、关联目标及其快照均在密文内。Hub 仍能看到随机记录 ID、版本、同步顺序、回收站状态、密文大小和请求时间。Hub 按版本拒绝冲突写入，客户端分批解密并完成搜索、关联筛选、导入去重和导出。工作台的全局命令搜索还会查询文件或会话，私密关键词请在备忘录内搜索。
- 安全上下文中的 IndexedDB 按账号隔离，摘要、正文与离线写入队列使用每次解锁独立生成的临时密钥加密。锁定、退出或换号会取消请求并清除缓存。关闭或刷新页面后需重新解锁，请在离开前等待未同步修改上传完成。用户主动导出的 JSONL 为明文。
- 运行 `npm run build:all` 后可用 `node scripts/smoke-memos.mjs` 验证同一保险库在局域网 HTTP、模拟公网域名 HTTP 和本机 Web Crypto 之间双向读写、风险确认和重新锁定。

## 核心机制速览

- **转写分页**：默认按渲染条目分页（`?items=60`，512 KiB JSON 软预算），透传 `nextCursor` 向前翻页；单条超大内容独占一页。
- **图片缓存**：用户发送的图片以内容寻址（`<sha256[:32]>.<ext>`）缓存在 `<stateDir>/images/`，绝不回写 Agent 原始会话文件；仅白名单栅格格式（拒绝 SVG 防 XSS）。
- **终端 PTY**：Shell 绑定在服务端会话而非 WebSocket，断线仅 detach；重连先下发屏幕快照再补发增量，超过 `AIVEOS_TERMINAL_IDLE_MS` 无人连接自动回收。
- **文件读写**：文本保存通过 `rev` 做乐观并发控制，冲突返回 `409 file_changed` 并保留前端草稿；支持新建、重命名、移动、删除与大文件/文件夹断点续传。
- **通知与 Web Push**：桌面浏览器通知、本地提示音与零依赖 VAPID PWA Web Push 统一由服务端事件驱动，支持按设备配置偏好与跨设备已处理自动消除。
- **构建戳**：前端 `dist` 按请求读磁盘（重建刷新即生效），后端 `dist` 启动时载入（重建须重启）；`/api/health` 同时返回进程与磁盘版本，不一致时设置页提示重启。

## 状态目录（默认 `.aiveos/`）

`apps/server/src/config.ts` 从模块路径向上定位仓库根目录，状态文件统一落在 `stateDir`（已加入 `.gitignore`，**切勿提交**）：

- `state.json`：JWT 签名密钥与登录 PIN
- `memos.sqlite` 与 `memo-backups/` 存放备忘录和最近 7 份按日生成的数据库快照。恢复快照后需要快照生成时的口令或恢复密钥。
- `conversations.sqlite` / `bots.sqlite` / `bots-grants.sqlite`：跨代理统一会话与 Bots 授权存储
- `*-sessions.json` / `agent-profiles.json`：各代理会话元数据与自定义供应商配置
- `web-push-vapid.json` / `web-push-subscriptions.json`：Web Push 密钥与设备订阅
- `images/` / `agents/`：图片只读缓存与运行时包（`images/` 随时可安全清空）
