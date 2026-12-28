# 一键安装与升级

Hub 提供统一的浏览器入口并自带本机 Runner；需要管理更多机器时，在其他机器添加远程 Runner。安装脚本自动校验发布产物，并支持 GitHub / Gitee 多镜像及国内 Node.js / npm 镜像回退。[查看 Release](https://github.com/aiveos-app/aiveos/releases)

| 渠道 | URL 片段 | 适用场景 |
|---|---|---|
| **正式发行版（默认）** | `releases/latest/download/` | 常规生产安装与升级 |
| **主分支开发版（latest）** | `releases/download/latest/` | 体验主分支最新通过 CI 的构建 |
| **指定正式版** | `releases/download/<标签>/` | 固定特定版本 |

## 安装前准备

- 使用实际运行服务的普通用户账户（默认工作目录为主目录，可用 `--workspace=<目录>` 指定）。
- 依赖工具：Linux/macOS 需 `curl`、`sh`、`tar` 与 `sha256sum`/`shasum`；Windows 需 PowerShell、`curl.exe`、`tar.exe`。
- Node.js：自动复用本机 Node.js `22.13+`，缺失时自动下载 Node.js 24 并准备 PM2 与锁定依赖。
- 按需在同一用户下登录要使用的 Agent CLI（Codex / Claude / OpenCode / Antigravity）。

## 1. 安装 Hub（含本机 Runner）

**Linux / macOS**

```sh
curl -LsSf https://github.com/aiveos-app/aiveos/releases/latest/download/hub-install.sh | sh
```

**Windows PowerShell**

```powershell
& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/aiveos-app/aiveos/releases/latest/download/hub-install.ps1').RawContentStream.ToArray())))
```

完成后终端打印实际访问地址（默认 `http://127.0.0.1:24770`）与登录 PIN。公网访问请配置 HTTPS 反代或 `--tls`，详见 [hub-tls.md](hub-tls.md)。

## 2. 添加远程 Runner

**推荐（工作台生成命令）**：登录 Hub →「设置 → 执行机器 → 添加执行机」→ 填写名称与平台 → 复制一键安装命令在目标机运行（连接令牌仅显示一次）。Runner 主动连入 Hub，无需开放入站端口。

**手动交互安装**（展开「Docker / 手动配置」复制连接令牌后运行）：

```sh
# Linux / macOS
curl -LsSf https://github.com/aiveos-app/aiveos/releases/latest/download/runner-install.sh | sh
```

```powershell
# Windows PowerShell
& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/aiveos-app/aiveos/releases/latest/download/runner-install.ps1').RawContentStream.ToArray())))
```

> 安装 `latest` 开发版只需将命令中的 `releases/latest/download/` 替换为 `releases/download/latest/`。

## 3. 升级已有安装

- **网页升级（推荐）**：打开「设置 → 更新」，支持单机升级、切换正式版/`latest` 渠道及批量更新远程 Runner（详见 [app-update.md](app-update.md)）。
- **命令行升级**：用原账户重跑对应安装命令并输入 `y`（无人值守传 `--yes`；自定义目录补 `--target=<目录>`）。升级自动保留配置、数据与端口，健康检查失败自动回滚。

## 4. 默认端口与常用参数

| 服务 | Hub 安装 | 远程 Runner |
|---|---|---|
| Hub 浏览器入口 | `24770` | — |
| Runner 私有服务 | `24771` | `24780` |
| Codex / OpenCode 私有端口 | `24772` / `24773` | `24781` / `24782` |

> 未显式指定端口且默认端口被占时，自动在 `24770–24999` 避让并写入 `aiveos.env`；健康检查自动绕过网络代理并合并 `NO_PROXY`。

Linux/macOS 在管道末尾用 `sh -s --` 传参；PowerShell 直接在命令后追加参数：

```sh
curl -LsSf https://github.com/aiveos-app/aiveos/releases/latest/download/hub-install.sh | sh -s -- \
  --workspace=/srv/projects --port=8080 --tls
```

| 参数 | 用途 |
|---|---|
| `--target` / `--workspace` / `--pm2-name` | 自定义安装目录、初始工作目录、PM2 名称 |
| `--port` / `--runner-port` / `--codex-port` / `--opencode-port` | 自定义各服务监听端口 |
| `--tls` / `--public-host` / `--public-origin` | 启用 Hub 原生 TLS、附加域名、浏览器 Origin 白名单 |
| `--hub-url` / `--runner-id` / `--runner-token-file` / `--hub-ca` | Runner 无人值守首装配置 |
| `--non-interactive` / `--yes` / `--no-start` / `--allow-root` | 无人值守首装 / 自动确认升级 / 跳过启动自启 / 允许 root 装 Hub |

## 5. 目录结构与常见问题

- **默认目录**：Linux/macOS 为 `${XDG_DATA_HOME:-$HOME/.local/share}/aiveos/{hub,runner}`；Windows 为 `%LOCALAPPDATA%\aiveos\{hub,runner}`。
- 服务管理、日志路径与各平台开机自启说明见 [pm2-release.md](pm2-release.md)。

| 现象 | 排查要点 |
|---|---|
| 下载脚本返回 `404` | 确认 [Releases](https://github.com/aiveos-app/aiveos/releases) 已发布对应渠道（正式版用 `latest/download`，开发版用 `download/latest`） |
| 提示 `Interactive input is unavailable` | 升级传 `--yes`；Runner 无交互首装传 `--non-interactive --hub-url=... --runner-token-file=...` |
| Nginx 反代后 JS/CSS 返回 `403` | 核对 `origin_not_allowed` 与 `AIVEOS_TRUST_PROXY` / `AIVEOS_PUBLIC_ORIGIN`，见 [hub-tls.md](hub-tls.md#3-公网-nginx-反向代理-tls推荐公网方案) |
| Runner 启动后仍显示离线 | 检查 Hub 地址连通性、令牌有效性、私有 CA 配置，并查看 `data/logs/` |
