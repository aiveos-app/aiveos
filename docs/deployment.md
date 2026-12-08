# 部署

四种方式，按场景选一个。首次部署前请先读 [SECURITY.md](../SECURITY.md) 的
安全部署清单：**不要把本服务直接暴露到公网。**

## 端口

| 端口 | 用途 |
|---|---|
| `3000` | 手动启动、Windows 服务或 Docker 的浏览器入口，HTTP / 原生 HTTPS |
| `24770` | GitHub Release 一键安装的 Hub 浏览器入口 |
| `24771` / `24772` / `24773` | 一键安装 Hub 的本机 Runner / Codex / OpenCode 私有端口 |
| `24780` / `24781` / `24782` | 一键安装远程 Runner 的私有服务 / Codex / OpenCode 端口 |
| `8788` | 部署的服务 spawn 的 codex app-server |
| `5800` | 开发模式的后端 |
| `5802` | 开发模式的前端（Vite） |
| `6800` | 开发模式的 codex app-server |
| `6820` | 开发模式的 opencode server（仅在发现不到后台 service 时） |
| `6900` / `6920` | 手动部署 Runner 的 codex / opencode 端口 |
| `6811` / `6812` | 一次性测试脚本各自的 app-server |

GitHub Release 安装器首次部署时优先使用表中端口，未显式指定的默认端口被占用后在 `24770–24999` 范围内自动寻找空闲端口。显式指定的端口必须可用且互不重复。升级沿用安装时保存的端口。开发端口与手动部署端口如上表所列。
Claude Code 不占端口，它每回合现起一个子进程。

开发和部署**必须**分开。supervisor 用轮询 `/readyz` 判断 app-server 就绪，这个
探测只认端口、不认进程；端口撞上会静默接到别人的 app-server 上。`npm run dev`
会在启动前预检端口，被占就报错退出。

## 怎么知道部署的是不是最新代码

设置页把前后端两半并排显示：

- **前端（本页）**：服务从磁盘实时读的 bundle，重建后刷新即生效。
- **服务端（进程）**：进程启动时载入的 dist，重建后必须重启。

`+未提交` 表示构建时工作区有未提交改动。提交号不一致说明只重建了一半。
`/api/health` 同时返回 `build` 和 `buildOnDisk`，两者不等时页面会提示
「已重建但未重启」。

## 方式一：直接跑（前台）

```bash
npm ci
npm run build:all      # 前端 + 后端；只跑 npm run build 只会构建前端
npm start              # 默认 0.0.0.0:3000
```

首次启动会自动生成 16 位强密码（大小写字母、数字与符号）作为 PIN 并打印在日志里，也可以在日志里看到手机访问地址。
想固定 PIN 就设置 `AIVEOS_PIN`。

开发时不要用 `npm start`（会和常驻服务抢 3000 端口），改用：

```bash
npm run dev            # 后端 5800 · 前端 5802 · app-server 6800
npm run dev:server     # 只起后端
npm run dev:web        # 只起前端
```

端口被占用时整段换掉：

```bash
node scripts/dev.mjs --server-port=5900 --codex-port=6901 --web-port=5902
```

Vite 绑在 `0.0.0.0`，开发模式也能用手机连 —— 地址是启动横幅里打印的 Network 行。

## 方式二：Windows 服务（后台常驻）

把 AiveOS 注册成 Windows 服务：开机自启、崩溃自动拉起、没有 CMD 窗口、
日志落盘。

```bat
:: 右键“以管理员身份运行”；直接双击也行，脚本会自己请求提权
scripts\windows\install-service.bat
```

脚本依次做：构建前后端 → 从 npm 取 `nssm.exe` → 注册服务 → 询问当前账户密码 →
启动并打印手机访问地址和 PIN。密码只作为服务凭据交给 NSSM，不写进脚本、配置
或日志。

常用操作：

```bat
scripts\windows\install-service.bat -DryRun           :: 只看它要做什么，不碰系统
scripts\windows\install-service.bat -Port 8080        :: 换端口
scripts\windows\install-service.bat -Pin 123456       :: 固定 PIN
scripts\windows\install-service.bat -Force            :: 重装
scripts\windows\uninstall-service.bat                 :: 卸载
```

日志在 `.aiveos\logs\service.out.log` 和 `service.err.log`。

**验证分三层，只有第三层是权威判据：**

```bat
sc.exe query AiveOS        :: 1. 注册了吗
sc.exe qc AiveOS           :: 2. 配置对不对（看 BINARY_PATH_NAME / START_TYPE）
curl http://localhost:3000/api/health   :: 3. 应用真的活着吗
```

NSSM 是代持服务的：node 崩溃时它会立刻重试拉起，SCM 仍显示 RUNNING。只有
`/api/health` 有响应才算成功。同一个启动横幅在 `service.out.log` 里反复出现
就是崩溃循环，去 `.err.log` 找原因。

更新已装好的服务：

```powershell
.\scripts\windows\update-service.bat          # 增量：只重建改动过的那一半
.\scripts\windows\update-service.ps1 -DryRun  # 先预览
.\scripts\windows\update-service.ps1 -All     # 全量重建并重启
```

它靠 `.aiveos\last-deploy.json` 记录的上次 commit 计算差集。**先构建、后
重启**：构建失败时线上仍跑着上一个可用版本；只有健康检查通过才更新部署记录。

## 方式三：PM2（Linux/macOS/Windows 后台常驻）

推荐使用 [GitHub Release 一键安装](quick-install.md)。自动准备依赖、安装和启动，重复执行可升级已有部署。

GitHub Actions 发布预编译的共享应用包和独立管理器。安装完成后，可在网页「设置 → 应用升级」检查更新并升级，也可再次运行相同安装命令。

Hub 的默认访问地址为 `http://127.0.0.1:24770`，自动避让端口后的访问地址以安装器输出为准。管理器直接访问本机服务进行健康检查，并将回环地址与已有的 `NO_PROXY` / `no_proxy` 合并。外部网络继续使用环境中的代理配置。

完整参数、TLS、runner 和回滚说明见 [pm2-release.md](pm2-release.md) 和
[deploy/README.md](../deploy/README.md)。

手动路线：构建机执行 `npm ci && npm run build:all`，把 `package.json`、
`package-lock.json`、两个 workspace 的 `package.json` 和 `dist/` 打包到目标机；
**不要打包 `node_modules`、`.aiveos` 或 `~/.codex`**。目标机安装依赖后：

```bash
npm ci
npx codex login          # 使用哪个代理就登录哪个
export AIVEOS_PIN=123456
export AIVEOS_WORKDIR=/absolute/path/to/workspace
export AIVEOS_STATE_DIR=/var/lib/aiveos
pm2 start apps/server/dist/index.js --name aiveos --cwd "$PWD" --time
pm2 save
```

`--cwd` 指向部署目录。更新代码后重新构建，再
`pm2 restart aiveos --update-env`。

## 方式四：Docker

```bash
cp .env.example .env
docker compose up -d --build
docker compose logs -f      # 看自动生成的 PIN（若未在 .env 指定）
```

- 状态持久化在 `aiveos-data` volume，工作区挂载到 `/app/workspace`。
- 三个代理的登录态都不在镜像里：需要时挂载 `~/.codex`、`~/.claude`、`~/.config/opencode`，
  或提供 `ANTHROPIC_*` 等环境变量。
- opencode 在 Docker 里通常要显式 attach：传 `OPENCODE_ATTACH_URL` + `OPENCODE_SERVER_PASSWORD`，
  并挂载 `~/.local/share/opencode`（会话库）和 `~/.config/opencode`（凭据）。不 attach 时使用
  随应用安装的 `@opencode/cli`，但会话不会与宿主机 TUI 共享。
- Codex CLI 在构建阶段单独装到 `/opt/codex-cli`，因为它在根
  `devDependencies` 里，会被 `npm prune --omit=dev` 删掉。版本从
  `package.json` 读取，不在 Dockerfile 里另写一份。
- 多 runner / Hub 模式见 [multi-runner.md](multi-runner.md)、
  [hub-tls.md](hub-tls.md)。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `AIVEOS_PIN` | 自动生成 | 登录 PIN。设了就用它 |
| `AIVEOS_NO_AUTH` | — | ⚠️ 真值则完全关闭鉴权，任何能访问端口的人都能操作机器 |
| `AIVEOS_WORKDIR` | Runner 使用运行账户的主目录，独立 `npm start` 使用应用目录 | 初始工作目录。Docker Compose 通过此变量指向 `/app/workspace`。用户在界面选择的目录优先。已认证的执行机支持浏览已挂载磁盘。 |
| `AIVEOS_HOST` / `PORT` | `0.0.0.0` / 手动启动 `3000` | 监听地址，一键安装写入实际选择的 Hub 端口 |
| `AIVEOS_STATE_DIR` | `./.aiveos` | 密钥 / PIN / 会话存档目录 |
| `AIVEOS_SESSION_TTL_MS` | 7 天 | 登录态有效期；支持多设备同时登录；修改 PIN 或「登出所有设备」会让旧 token 立即失效 |
| `AIVEOS_TRUST_PROXY` | 关 | 只有真的在反向代理 / 隧道后面才开；开启后登录限流信任 `X-Forwarded-For` |
| `AIVEOS_SECURE_COOKIE` | 关 | 前面有 TLS 终结时设 `1` |
| `AIVEOS_TERMINAL` | 开 | 设为 `off` 关闭终端直连 |
| `AIVEOS_SHELL` | Windows 为 `powershell.exe` | 终端使用的 shell |
| `AIVEOS_TERMINAL_IDLE_MS` | 30 分钟 | shell 在无人连接后多久回收 |
| `AIVEOS_LOG` | `info` | `silent` / `info` / `debug` |
| `CODEX_WS_URL` | — | 附加到已有的 app-server，而不是自己 spawn |
| `CODEX_PORT` / `CODEX_BIN` | `8788` / PATH | 自建 app-server 时的端口与可执行文件 |
| `OPENCODE_ATTACH_URL` | — | 附加到已有的 opencode service（也可用 `OPENCODE_URL`） |
| `OPENCODE_SERVER_PASSWORD` | — | 附加 service 的密码；不填则读 `service.json` |
| `OPENCODE_PORT` / `OPENCODE_BIN` | 开发 `6820`、runner `6920` / 内置 CLI | 私有 `opencode serve` 的端口与可执行文件 |
| `OPENCODE_SERVICE_FILE` | 用户 state 目录 | 覆盖 `~/.local/state/opencode/service.json` 的位置 |
| `OPENCODE_NO_ATTACH` | 关 | 真值则跳过发现，总是起私有 server |

**`AIVEOS_TRUST_PROXY` 默认关闭是承重的。** 登录限流按客户端地址计数；开启
后它信任客户端自己写的 `X-Forwarded-For`，任何人轮换这个头就能对登录 PIN 做
无限次猜测。只有前面真的有人设置这个头时才开。

## 健康检查

Windows 的 PM2 部署启用 `shutdown_with_message` 和 `treekill`。更新器停进程前记录该应用的子进程，停机后按 PID 和创建时间校验并回收残留进程；不会按端口查杀其他服务。

升级失败时可再次运行原安装命令或在网页中重试。管理器独立准备新版本，并保留 `aiveos.env`、`data/` 和原可用版本。

一键安装的 Hub 可使用以下命令检查状态，端口以 `aiveos.env` 为准。

```bash
curl --noproxy 127.0.0.1 http://127.0.0.1:24770/api/hub
```

手动启动的独立服务可检查 `/api/health`。

```bash
curl http://localhost:3000/api/health
```

```json
{
  "ok": true,
  "uptime": 241,
  "providers": [
    { "id": "codex", "ready": true },
    { "id": "claude", "ready": null }
  ],
  "roots": ["<workspace-root>"],
  "terminal": { "enabled": true }
}
```

- Codex 的 `ready` 来自 app-server supervisor。
- **Claude 的 `ready` 恒为 `null`，不是故障。** 判断 Claude 请用
  `/api/providers`：`available` 会真的起一次 CLI，`authenticated` 看
  `account.tokenSource`。
