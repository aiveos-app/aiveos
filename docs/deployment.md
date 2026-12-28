# 部署指南

按场景选择一种方式即可。首次部署前请先阅读 [SECURITY.md](../SECURITY.md)：**不要将 AiveOS 直接暴露到公网**，公网访问请前置 HTTPS 反向代理或受信任 VPN。

| 方式 | 适用场景 | 推荐度 |
|---|---|---|
| **一键安装（PM2 + 管理器）** | 日常使用、单机 / 多机 Hub + Runner、支持网页在线升级与开机自启 | **首选**，见 [quick-install.md](quick-install.md) |
| **Docker Compose** | 服务器容器化部署 | 推荐 |
| **Windows NSSM 服务** | Windows 源码部署后台常驻 | 可选 |
| **前台源码直跑** | 本地开发或临时验证 | 开发专用 |

## 端口分配速查

| 场景 | 浏览器入口 | Runner 私有 | Codex | OpenCode |
|---|---|---|---|---|
| 一键安装 Hub（含本机 Runner） | `24770` | `24771` | `24772` | `24773` |
| 一键安装远程 Runner | — | `24780` | `24781` | `24782` |
| 手动 `npm start` / Docker / Windows 服务 | `3000` | — | `8788` | — |
| 手动 `start:hub` / `start:runner` | `5900` | `5901` | `6900` | `6920` |
| 本地开发 `npm run dev` | `5802`（后端 `5800`） | — | `6800` | `6820` |

- Claude Code 与 Antigravity 不占用监听端口；测试脚本默认使用 `6811/6812`。
- 一键安装未显式指定端口且默认端口被占时，自动在 `24770–24999` 内避让并写入 `aiveos.env`。
- **开发与部署必须隔离端口**：`codex app-server` 探活仅认端口不认进程，撞端口会误连其他服务。

## 方式一：一键安装（PM2，推荐）

直接运行 [一键安装与升级](quick-install.md) 中的脚本，自动准备 Node.js、PM2、依赖与开机自启；后续可在网页「设置 → 更新」一键升级。服务管理与目录结构见 [pm2-release.md](pm2-release.md)，HTTPS/反代见 [hub-tls.md](hub-tls.md)。

如需纯手动 PM2 部署，在构建机 `npm ci && npm run build:all` 后，仅拷贝 `package.json`、`package-lock.json`、各 workspace 的 `package.json` 和 `dist/`（**勿拷 `node_modules` / `.aiveos`**），目标机执行 `npm ci` 后启动：

```bash
pm2 start apps/server/dist/index.js --name aiveos --cwd "$PWD" --time && pm2 save
```

## 方式二：Docker Compose

```bash
cp .env.example .env
docker compose up -d --build
docker compose logs -f   # 未设 AIVEOS_PIN 时从日志获取首次生成的 PIN
```

- 状态持久化在 `aiveos-data` 卷，工作区默认挂载到 `/app/workspace`。
- **代理凭据不打入镜像**：按需挂载 `~/.codex`、`~/.claude`、`~/.config/opencode`、`~/.gemini`，或通过环境变量传入 API Key。
- OpenCode 建议通过 `OPENCODE_ATTACH_URL` + `OPENCODE_SERVER_PASSWORD` 附着到宿主机服务，或挂载 `~/.local/share/opencode`；Codex CLI 在构建阶段从 `package.json` 锁定版本安装至 `/opt/codex-cli`。
- 多执行机 Hub/Runner Compose 配置见 [multi-runner.md](multi-runner.md) 与 [hub-tls.md](hub-tls.md)。

## 方式三：Windows 服务（NSSM）

```bat
scripts\windows\install-service.bat             :: 自动提权、构建、注册并启动
scripts\windows\install-service.bat -Port 8080 -Pin 123456
scripts\windows\uninstall-service.bat           :: 卸载
```

日志位于 `.aiveos\logs\service.out.log` 与 `service.err.log`。验证是否真正可用**必须看 `/api/health`**（NSSM 崩溃重启期间 SCM 仍显示 RUNNING）。增量更新运行 `.\scripts\windows\update-service.bat`（先构建后重启，失败自动回滚）。

## 方式四：源码直跑（前台 / 开发）

```bash
# 生产前台
npm ci && npm run build:all && npm start

# 开发模式（热更新，绝不碰 3000 端口）
npm run dev            # 后端 5800 · 前端 5802 · Codex 6800
```

首次启动若未设置 `AIVEOS_PIN`，自动生成 16 位强密码打印到日志。

## 常用环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `AIVEOS_PIN` | 自动生成 | 登录 PIN |
| `AIVEOS_NO_AUTH` | 关 | ⚠️ 设为真值将关闭全部鉴权，切勿用于可公网/共享访问的环境 |
| `AIVEOS_HOST` / `PORT` | `0.0.0.0` / `3000` | 监听地址与端口（一键安装默认 `24770`） |
| `AIVEOS_WORKDIR` | 主目录 / 应用目录 | 初始工作目录（界面已选目录优先） |
| `AIVEOS_STATE_DIR` | `./.aiveos` | PIN、JWT 密钥、会话与配置状态目录 |
| `AIVEOS_SESSION_TTL_MS` | 7 天 | 登录态有效期；改 PIN 或登出全部设备后旧 token 立即失效 |
| `AIVEOS_TRUST_PROXY` | 关 | ⚠️ **仅在可信反代后开启**，否则客户端可伪造 `X-Forwarded-For` 绕过登录限流 |
| `AIVEOS_SECURE_COOKIE` | 关 | 前置 HTTPS 终结时设 `1` |
| `AIVEOS_TERMINAL` / `_SHELL` / `_TERMINAL_IDLE_MS` | 开 / 系统默认 / 30m | 终端开关（`off` 禁用）、默认 Shell 与空闲回收时长 |
| `AIVEOS_LOG` | `info` | 日志级别：`silent` / `info` / `debug` |
| `CODEX_WS_URL` / `CODEX_PORT` / `CODEX_BIN` | — / `8788` / 自动 | 附着外部 app-server 或覆盖私有端口/二进制 |
| `OPENCODE_ATTACH_URL` / `_SERVER_PASSWORD` / `_PORT` / `_BIN` / `_NO_ATTACH` | — | 附着外部 OpenCode 服务或覆盖私有服务配置 |
| `ANTIGRAVITY_BIN` | 自动探测 | 显式指定 `agy` 可执行文件完整路径 |
| `AIVEOS_MEMORY_URL` / `_TOKEN` | — | AiveMemory 记忆中心地址与管理令牌，详见 [aivememory.md](aivememory.md) |
| `AIVEOS_PUSH_SUBJECT` | `mailto:noreply@aiveos.local` | Web Push VAPID 联系主体 |

## 健康检查与版本核对

```bash
# 一键安装 Hub
curl --noproxy 127.0.0.1 http://127.0.0.1:24770/api/hub

# 单机服务
curl http://localhost:3000/api/health
```

- **版本同步**：前端 `dist` 实时读盘、刷新生效；后端 `dist` 启动载入、重建须重启。`/api/health` 同时返回 `build` 与 `buildOnDisk`，不一致时「设置 → 关于/更新」会提示重启。
- **Claude 状态说明**：`/api/health` 中 Claude 的 `ready` 恒为 `null`（因其每回合现起子进程），检查是否可用请查 `/api/providers`。
