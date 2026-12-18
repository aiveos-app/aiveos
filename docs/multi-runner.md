# 多 Runner（Hub / Runner）

AiveOS 可以把「浏览器入口」和「真正执行代理的机器」分开：一台机器运行
Hub，其他机器运行 runner 并主动连接 Hub。runner 不需要公网 IP，也不需要开放
入站端口。原有的单机 `npm start` 继续可用。

## 连接中断与升级

先升级 Hub 并刷新工作台，再从「设置 → 更新」逐台或批量升级远程 Runner。现有凭据继续使用。浏览器、Hub 和 Runner 都支持租约时，已建立的工作台 WebRTC 直连每 30 秒向 Hub 续期，有效期为 300 秒。旧版组合沿用原来的断连处理。

控制通道临时中断时，已授权的直连可用到最近一次续期的截止时间。新建直连、Hub 转发和管理操作仍需 Hub。禁用、删除、轮换令牌或注销会撤销相关授权。撤销消息无法送达时，Runner 在租约到期后关闭直连。Hub 重启后若找不到原授权，工作台需重新建立连接。

桌面工作台对每台 Runner 的会话列表、项目和代理状态查询共用两个并发名额，排队和查询合计最多 12 秒。搜索按执行机分别显示结果。发送消息和写入文件不受这组查询超时限制。

## 结构

```text
浏览器 ──HTTP(S)/WS(S)──► Hub ──runner 主动建立的 WS/WSS──► runner 本机服务
                                                             ├── Codex
                                                             ├── Claude
                                                             ├── 文件
                                                             └── PTY
```

Hub 提供登录、静态 Web、Runner 名单和转发。代理、文件、图片和 PTY 都留在各自的
Runner。统一工作台仍通过 `/r/<runnerId>/...` 请求资源，会话和审批以所属 Runner 区分。

浏览器先通过 Hub 打开工作台，同时尝试与 Runner 建立 WebRTC 直连。浏览器和 Runner
可以直接连通时，工作台会在直连稳定后切换会话、终端和常用 API。直连中断或网络阻止
直连时，工作台继续使用 Hub 转发，并在后台重试。现有 Hub 地址和 Runner 接入方式可继续使用。

## 统一工作台

Hub 配置了多台 Runner 时，桌面端可从 `/workbench` 进入。原有会话侧栏按 Runner 和工作目录分组，
搜索可查找各台在线 Runner 的会话。点会话旁的分屏图标即可并排打开，顶部布局菜单支持单屏、
上下分屏、左右分屏和最多四个窗格。拖动分隔线可调整比例。`Ctrl+K`（macOS 使用 `⌘K`）打开命令面板，
可以跨 Runner 查找会话，也可以在焦点 Runner 上打开文件、改动和终端。手机沿用会话页和执行机器选择器。
刷新后会恢复已打开的标签和分屏布局。右键侧栏的 Runner 标题可修改显示名称，Hub 会保存该名称。

标签提示和底部状态栏显示执行机器。从会话打开的文件跟随该会话，新建终端可以沿用焦点窗格的 Runner
和目录。同一浏览器标签页刷新后会恢复终端抽屉，并尝试重新连接原 PTY。
已有 `/r/<runnerId>/...` 链接会打开该 Runner 的目标会话。

## 数据与恢复

- Agent 凭据、源码、历史、偏好、图片缓存和 PTY 都留在 runner。
- Hub 的登录状态独立持久化；runner 名单由配置文件提供，第一阶段不需要数据库。
- WS/WSS 断开时清理传输请求与代理 socket，独立 runner 的执行服务继续运行。
- 浏览器靠现有的订阅 / 历史 / 审批重放 / PTY 快照恢复可见状态。
- **没有事件可靠补发或 exactly-once 保证。** 超时或断线的执行命令不会自动重试；
  用户应先检查历史与运行状态再决定是否操作。

## 代码入口

| 文件 | 职责 |
|---|---|
| `apps/server/src/distributed/hub.ts` | Hub 启动、默认 runner 子进程及退出清理 |
| `apps/server/src/distributed/hubApp.ts` | 登录、runner 名单、凭据认证、同源检查、转发、静态资源 |
| `apps/server/src/distributed/runner.ts` | 独立 runner，启动私有本机执行服务 |
| `apps/server/src/distributed/bridge.ts` | 主动 WS/WSS、重连、本机 HTTP/WS 桥接 |
| `apps/server/src/distributed/tunnel.ts` / `wire.ts` | 多路复用、超时、路径/头白名单、消息和队列限制 |
| `apps/web/src/lib/runner.ts` | URL 作用域和存储键隔离 |
| `apps/web/src/components/RunnerSelector.tsx` | 机器选择、在线状态 |
| `apps/web/src/components/desktop/DesktopWorkbenchShell.tsx` | 桌面工作台和各窗格的 Runner 作用域 |

有可用 Chromium 或 Edge 的环境可运行以下浏览器验收。真实 Hub 验收使用两条临时 Runner 连接。

```bash
npm run test:workbench-browser --workspace=@aiveos/web
npm run build:all
npm run test:workbench-hub --workspace=@aiveos/web
```

## 本机启动

```bash
npm run build:all
npm run start:hub
```

访问 `http://127.0.0.1:5900`。未设置 PIN 时在 Hub 日志中查看自动生成值。默认
同时启动 `local` runner（私有 API 回环 5901，Codex 6900，OpenCode 6920）。

开发时可以直接跑 TS：

```bash
npm run dev:hub
npm run dev:runner
```

Hub 使用已构建的前端。若使用 Vite，设置 `AIVEOS_BACKEND=http://127.0.0.1:5900`，
并给 Hub 设置对应 Vite 地址的 `AIVEOS_PUBLIC_ORIGIN`。

开发真实 Agent 时，使用独立的 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 和工作区，防止
与既有服务打开同一个 Agent 会话。

## 添加远程 runner

**在设置页添加（推荐）。** 用浏览器登录 Hub → 设置 → 执行机器 → 添加执行机，
填写名称后选择 Windows 或 Linux/macOS，确认 Hub 地址，再点击「复制安装命令」。在 Runner 机器的终端粘贴运行，也可下载脚本。Docker 或手动部署可展开环境变量配置并复制连接令牌或环境变量。 [一键安装说明](quick-install.md)
关闭面板后令牌无法再次查看，丢失时在列表里「刷新令牌」重新生成（旧令牌立即失效、
在线连接会断开）。删除执行机同样立即吊销令牌并断开连接。

名单由 Hub 写入它的状态目录（未设置 `AIVEOS_RUNNERS_FILE` 时是
`<stateDir>/runners.json`，Docker 下也就是 `hub-data` 卷），改动即时生效，不需要
重启。**不要同时用命令行改同一个文件**：Hub 是唯一写入者，外部修改要等重启才可见，
而且下一次页面操作会按内存里的名单重写文件。

命令行方式仍适用于无浏览器的场景（Hub 已停止时写入同一个文件）：

```bash
node scripts/create-runner.mjs --id=runner-b --name=机器B --file=/path/to/runners.json
```

明文 token 只输出一次，文件里只有 SHA-256。用这种方式新增/删除后需要重启 Hub。
如果 `AIVEOS_RUNNERS_FILE` 指向宿主挂载文件，该文件必须**可写**，否则页面上的
创建/刷新/删除会返回 `runner_store_unwritable`。

runner 机器上构建相同版本，设置：

```bash
export AIVEOS_HUB_URL="wss://vibe.example.com"
export AIVEOS_RUNNER_ID="runner-b"
export AIVEOS_RUNNER_TOKEN="<生成的独立 token>"
export AIVEOS_WORKDIR="/srv/projects" # 可选，默认使用运行账户的主目录
npm run start:runner
```

跨机器同时支持 WS 与 WSS。局域网可以直接用 `ws://<hub-lan-ip>:5900`，无需
配置 TLS。使用 WS/WSS 都需要 runner ID 和 token；runner 不开放入站端口。

本机执行服务另有随机私有 token，只有 bridge 持有；Hub 登录 Cookie、runner
长期 token 都不会转发到该服务。

局域网直接访问时，Hub 设置 `AIVEOS_PUBLIC_ORIGIN=http://<hub-lan-ip>:5900`、
`AIVEOS_SECURE_COOKIE=0`。Docker Hub 额外设置 `HUB_BIND=0.0.0.0`。

## 配置

| 变量 | 默认 / 说明 |
|---|---|
| `PORT` | Hub 5900 |
| `AIVEOS_RUNNER_MAX_BODY_MB` | Hub 和 runner 单次转发的数据上限，默认 15 MiB，可设为 1–100 的整数 |
| `AIVEOS_RUNNER_PORT` | runner 私有 HTTP 5901 |
| `CODEX_PORT` | runner Codex 6900；分布式入口忽略外部 `CODEX_WS_URL` |
| `OPENCODE_PORT` | runner OpenCode 6920；attach 模式仍可用 `OPENCODE_ATTACH_URL` |
| `AIVEOS_STATE_DIR` | Hub `.multi-runner/hub`；独立 runner `.multi-runner/runners/<id>` |
| `AIVEOS_DEFAULT_RUNNER_STATE_DIR` | Hub 托管默认 runner 的状态路径 |
| `AIVEOS_DEFAULT_RUNNER` | 默认启用；`off` 表示只运行 Hub |
| `AIVEOS_DEFAULT_RUNNER_ID` / `_NAME` | `local` / 本机 |
| `AIVEOS_WORKDIR` | 本机和远程 Runner 的初始工作目录，默认使用各自运行账户的主目录 |
| `AIVEOS_RUNNERS_FILE` | 远程名单 JSON 文件 |
| `AIVEOS_HUB_URL` | runner 连接地址，`ws://` 或 `wss://` |
| `AIVEOS_PUBLIC_ORIGIN` | 可选，浏览器入口 Origin 的逗号分隔允许列表，不带尾部 `/`。未配置时按请求协议与 `Host` 推导，反向代理设置见 [Hub TLS 部署](hub-tls.md) |
| `AIVEOS_SECURE_COOKIE` | HTTPS 部署设 `1` |
| `AIVEOS_HOST` | Hub 默认 `0.0.0.0`；runner 始终回环监听 |
| `AIVEOS_HUB_TLS` | `off`（默认）或 `on` |
| `AIVEOS_HUB_TLS_CERT_FILE` / `_KEY_FILE` | Hub 原生 TLS 的证书链和私钥 |
| `AIVEOS_HUB_CA_FILE` | runner 仅信任指定 PEM CA |
| `AIVEOS_DEFAULT_RUNNER_HUB_URL` | 默认 runner 使用的地址，协议必须匹配 Hub TLS 模式 |

同一机器运行多个 runner 时，HTTP 端口、Codex 端口、状态目录和必要的 Agent
配置目录都要分别设置。runner 私有端口会拒绝 3000/8788，避免接入已有的单机
服务。

自定义传输上限时，Hub 和独立 runner 使用相同值。PM2 部署在各自安装目录的 `aiveos.env` 中设置，
再用各自的 `ecosystem.config.cjs` 重新加载配置；Docker Compose 部署在 `.env` 中设置后重新创建容器。
Hub 管理的本机 runner 会继承 Hub 的值。该设置在进程启动时读取。

## 部署

局域网可直接使用 HTTP/WS，也可以由程序加载证书提供 HTTPS/WSS；公网可以沿用
Nginx 证书。完整配置见 [hub-tls.md](hub-tls.md)。

- **Hub**：`docker compose -f docker-compose.hub.yml up -d --build`。设置
  `AIVEOS_PIN`；默认仅发布宿主机回环 5900，前面使用 Caddy 或 nginx。
  示例见 [Caddyfile.multi-runner.example](Caddyfile.multi-runner.example)、
  [nginx.example.conf](nginx.example.conf)（含 X-Forwarded-For
  覆盖、登录限流与安全响应头）。
- **远程 runner**：`docker compose -f docker-compose.runner.yml up -d --build`。
  设置 Hub URL、runner ID、token 和宿主机工作区目录。无需发布端口。
- **Windows 远程 runner**：运行 `scripts\windows\install-runner-service.bat`，用
  NSSM 注册成 Windows 服务 —— 没有命令行窗口、开机自启、崩溃自动拉起。脚本会
  依次询问 Hub 地址、runner ID 和 token（token 输入不回显）。卸载用
  `nssm remove AiveOSRunner confirm` 或 services.msc。
- 给容器中的默认 / 远程 runner 挂载各自的 Agent 配置目录，确保 CLI 已登录。
- Docker Hub 加远程名单：默认无需配置，设置页写入 `hub-data` 卷里的
  `<stateDir>/runners.json`。要在宿主机保留副本时，先创建
  `runner-credentials.json`，启用 Compose 内注明的**可写**挂载并设置
  `HUB_RUNNERS_FILE=/app/runner-credentials.json`。文件里只有摘要，不能提交仓库。
- systemd / NSSM / launchd：分别托管
  `node apps/server/dist/distributed/hub.js` 和
  `node apps/server/dist/distributed/runner.js`，使用对应账户运行，保证工作区和
  Agent 凭据可读。
- HTTPS 入口只转发到 Hub，不直接开放 runner 端口；反代要允许 WebSocket。
  默认不信任转发 IP 头；开启 `AIVEOS_TRUST_PROXY` 时必须限制 Hub 只能由
  可信反代访问。

## 核对改动与提交

会话结束后，若本轮有文件改动或开发服务地址，可从「本轮验收」继续。卡片按本轮事件统计文件和可识别的测试命令。没有退出结果时不会标为通过。仅有仓库差异时，「审查仓库改动」会包含其他人或其他会话留下的修改。

在桌面「源代码管理」或手机「文件 → 改动」中，点文件名查看对应范围。点「多选」后，勾选文件并点「暂存选中」才会写入暂存区。部分暂存的文件会同时出现在两组，点「核对提交」可查看确切内容。

点提交框旁的星光图标，会把已暂存差异和拟写请求放入会话草稿。检查其中的敏感信息后再发送。收到单行建议后，在同一页面的 Git 面板点「采用建议」。建议有效期为 15 分钟，分支或暂存内容不符时无法采用。提交和推送均须另行操作。

## 应用预览

1. 在对应执行机启动 HTTP 开发服务。Runner 运行在容器中时，回环地址指向该容器。
2. 点击会话或终端中的「在执行机预览」，或从桌面「应用预览」、手机「文件 → 预览」进入。端口列表只表示发现了监听进程。选择服务后才会发送请求，也可以输入 `5173/orders` 或 `http://[::1]:5173/orders`。
3. 服务可以命名或固定，偏好按执行机和项目保存在当前浏览器。点击地址可修改路径。手机向下滚动会收起底部工具栏，向上滚动或点浮动按钮即可恢复。桌面在「预览选项」中可并排打开 390 和 768 像素两份页面，两份页面各自运行。连接失败时先确认执行机、端口和监听地址，再点「重试」。
4. 点「反馈给 Agent」可框选页面、描述问题或上传截图。支持区域截取的浏览器可选择共享当前标签页，只截取预览区域。拖动可在截图上标记问题。点击「加入会话草稿」后核对内容再发送。反馈会省略地址中的查询参数和片段，请自行检查路径、截图中的敏感信息。

**授权和隔离**

- Hub 和 Runner 都需要升级到支持隔离预览的版本。登录后由 Hub 创建限定执行机和端口的临时地址，有效期 30 分钟。退出登录会撤销相关授权。过期后点「重新加载」获取新地址。
- 持有完整预览地址的人在有效期内可以访问该服务。请勿分享该地址或将它写入访问日志。预览应用可向所选服务发送写请求，请只打开可信的开发服务。
- 预览页在沙箱里执行，无法读取工作台的登录 Cookie 或浏览器存储。应用资源请求限于当前预览路径及允许的内嵌资源。依赖 Cookie、浏览器存储、OAuth、外部 CDN 或嵌套框架的应用可能无法正常运行。打开新标签页仍沿用相同隔离策略。

**传输和部署**

- 支持回环 HTTP、常见静态资源、模块导入、JSON、纯文本和 URL 编码表单请求。响应体上限 14 MiB，开发服务请求超时 12 秒。WebSocket 仅支持 Vite 热更新。自定义 WebSocket、持续事件流、HTTPS 上游和依赖独立站点根路径的路由需要单独适配。
- 反向代理需保留外部 Host 和端口，转发 `/api/preview-session`、`/api/preview-app/` 和 `/ws/preview-app/`，允许 WebSocket 升级。保留 Hub 返回的 CSP，仅对隔离预览页允许工作台同源嵌入。示例见 [nginx.example.conf](nginx.example.conf)。

## 传输约束

- 协议版本 `aiveos-runner-v1`。
- 每 runner 最多 64 个并发 HTTP 和 64 个 WS。
- HTTP 请求和响应默认各限 15 MiB；通道帧上限计入 Base64 编码和封包空间，发送缓冲上限为两帧。
- HTTP 默认超时 120 秒。仅转发执行 API、会话和终端 WebSocket 以及受限的 Vite 预览连接。登录接口和用户 Cookie 不会转发到执行机。
- 同一 runner ID 只能有一个活连接，重复进程被拒。
- 断线使用指数退避重连；心跳识别半开连接。
- Hub 重启不会终止独立远程 runner 的本机服务；Hub 托管的默认 runner 随 Hub
  正常退出。runner 进程重启不能恢复 PTY。

## 后续范围

以下能力**尚未实现**：

- Hub 持久化的 SQLite 会话索引和离线完整历史
- 一次性配对码（目前是设置页里的一次性令牌展示）
- 执行操作的持久幂等账本和结果查询
- 事件序号、补发与一致性快照
- 独立应用预览域名和通用 WebSocket 转发
- 多用户、资源 ACL、审计与配额
