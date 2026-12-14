# 一键安装与升级

Hub 提供统一的浏览器入口并自带本机 Runner。需要管理多台开发机器时，在其他机器上添加远程 Runner。安装脚本从 GitHub Release 下载并校验对应的部署包。[查看 Release 版本与资产](https://github.com/aiveos-app/aiveos/releases)

| 安装版本 | 下载路径 | 适用场景 |
| --- | --- | --- |
| 正式发行版（默认） | `releases/latest/download/` | 常规安装与升级 |
| 主分支开发版（latest） | `releases/download/latest/` | 体验主分支最新通过 CI 的构建 |
| 指定正式版本 | `releases/download/<版本标签>/` | 固定到指定版本 |

## 安装前准备

- 新安装的本机和远程 Runner 默认使用运行账户的主目录。可传入 `--workspace=<目录>` 指定项目目录。
- 使用实际运行服务的普通用户账户。Linux/macOS 需要 `curl`、`sh`、`tar` 和 `sha256sum` 或 `shasum`，Windows 需要 PowerShell、`curl.exe` 和 `tar.exe`。
- 安装器复用本机的 Node.js 22.13+ 和 npm，缺少兼容版本时自动下载与发布包对应的 Node.js 24。安装需要访问 GitHub Releases、npm registry，自动下载 Node.js 时还需访问 nodejs.org。安装器会准备 PM2 和锁定版本的运行依赖，并根据实际运行环境使用预编译的原生依赖或在本机编译。
- 按需使用运行服务的用户登录 Codex、Claude Code 等代理 CLI。

## 安装 Hub（默认正式发行版）

**Linux / macOS**

```sh
curl -LsSf https://github.com/aiveos-app/aiveos/releases/latest/download/hub-install.sh | sh
```

**Windows PowerShell**

```powershell
& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/aiveos-app/aiveos/releases/latest/download/hub-install.ps1').RawContentStream.ToArray())))
```

首次安装会下载独立管理器及已构建的应用包，准备依赖并启动 Hub 和本机 Runner，默认浏览器端口为 `24770`。终端会输出实际访问地址及 PIN。默认端口可用时，可在 Hub 机器打开 `http://127.0.0.1:24770`，手机或其他机器使用 Hub 的局域网地址访问。

在受信任的局域网或 VPN 内使用。HTTPS 可在首次安装时通过 `--tls` 启用，也可配置反向代理。已安装的 Hub 可编辑 `aiveos.env` 并重新加载服务。 [Hub TLS 和 Nginx 配置](hub-tls.md)

## 安装 Runner（默认正式发行版）

1. 登录 Hub，在「设置 → 执行机器 → 添加执行机」填写名称，点击「添加并生成安装命令」。
2. 选择 Windows 或 Linux/macOS，确认 Hub 地址可从目标机器访问。有私有 CA 时，在「安装选项」填写目标机器上的 CA 公钥证书路径。
3. 点击「复制安装命令」，在目标机器打开 PowerShell 或终端，粘贴并运行。也可下载脚本。命令和脚本包含连接令牌，令牌只在本次对话框中显示。
4. 安装器自动启动 Runner。回到 Hub 执行机器列表，确认新执行机显示「在线」。Runner 主动连接 Hub，默认私有服务端口为 `24780`，无需为远程 Runner 开放入站端口。

生成的命令默认使用 Hub 当前的发布渠道，可在「安装选项」切换。无人值守 HTTPS 首装需要支持 `--non-interactive` 的安装器。使用旧版安装器时，公开 CA 的路径提示可直接按 Enter。

### 交互安装

展开「Docker / 手动配置」并复制连接令牌，在目标机器运行对应平台的命令。

**Linux / macOS**

```sh
curl -LsSf https://github.com/aiveos-app/aiveos/releases/latest/download/runner-install.sh | sh
```

**Windows PowerShell**

```powershell
& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/aiveos-app/aiveos/releases/latest/download/runner-install.ps1').RawContentStream.ToArray())))
```

按提示输入 Runner 能访问的 Hub 地址，再粘贴连接令牌。旧版独立 token 还需填写 Runner ID。公开受信任证书的 CA 路径可留空，私有 CA 填写 Runner 机器上的证书路径。

## 安装端口与网络代理

| 服务 | Hub 安装 | 远程 Runner 安装 |
| --- | --- | --- |
| Hub 浏览器入口 | `24770` | — |
| Runner 私有服务 | `24771` | `24780` |
| Codex 私有端口 | `24772` | `24781` |
| OpenCode 私有端口 | `24773` | `24782` |

首次安装时，未显式指定的默认端口被占用后，安装器在 `24770–24999` 范围内自动选择空闲且互不重复的端口。显式指定的端口必须可用，重复或占用时安装会报错。实际端口写入安装目录的 `aiveos.env`，之后升级沿用该配置。

管理器直接连接本机服务进行健康检查，并在服务配置的 `NO_PROXY` / `no_proxy` 中补充回环地址，合并已有例外项。外部网络连接继续使用已有代理配置。

## 安装主分支开发版（latest）

在上面的 Hub 或 Runner 安装命令中，把 `releases/latest/download/` 换成 `releases/download/latest/` 即可选用主分支预发行版，Linux、macOS 和 Windows 均适用。需要指定版本时使用 `releases/download/<版本标签>/`。安装器会显示版本和提交号。

## 升级已有安装

### 网页升级

登录后打开「设置 → 更新」。Hub 在版本行检查并确认升级，远程 Runner 可通过「更新执行机」或「批量更新」选择并升级。页面显示渠道、版本、提交号和更新进度。Hub 自带的 Runner 随 Hub 更新。

首次安装自动记录正式版或 `latest` 渠道，也可在网页中选择其他渠道并确认版本切换。正式版检查最新正式 Release，`latest` 检查主分支的最新构建，版本号相同但提交不同也能识别。

### 命令行升级

在原安装用户的终端再次运行对应安装命令。出现 `Upgrade this installation? [y/N]` 时输入 `y` 确认，或直接按 Enter 保留当前安装。升级保留配置、凭据、数据和端口。管理器核验新版本的健康状态，失败时回滚。

- 升级会沿用 `aiveos.env` 中已有的 `AIVEOS_WORKDIR`。如需使用主目录，将该行改为 `AIVEOS_WORKDIR=`，再用对应实例的 PM2 执行 `restart "<安装目录>/ecosystem.config.cjs" --update-env`。工作台已经保存的目录仍优先。 [PM2 服务管理](pm2-release.md#管理服务)
- 自定义安装目录时，传入原有的 `--target=<安装根目录>`。
- 切回正式版时，运行对应角色的正式版命令并确认。
- 无人值守升级使用 `--yes`。

## 自定义安装与无人值守升级

Linux/macOS 在管道末端用 `sh -s --` 传参。PowerShell 在安装命令后追加参数，例如 `'--workspace=D:\code' '--port=8080'`。

```sh
curl -LsSf https://github.com/aiveos-app/aiveos/releases/latest/download/hub-install.sh | sh -s -- \
  --workspace=/srv/projects --port=8080 --tls

curl -LsSf https://github.com/aiveos-app/aiveos/releases/latest/download/runner-install.sh | sh -s -- \
  --non-interactive --hub-url=https://hub.example.com --runner-token-file=/path/to/connection-token
```

Runner 示例使用包含 `ID:token` 的令牌文件。若只有独立 token，同时传入 `--runner-id`。私有 CA 可通过 `--hub-ca` 指定。

| 参数 | 用途 |
| --- | --- |
| `--target` | 安装根目录 |
| `--workspace` | 首次安装的初始工作目录，省略时使用运行账户的主目录 |
| `--pm2-name` | 自定义 PM2 应用名称 |
| `--port` | Hub 浏览器端口，默认 `24770` |
| `--runner-port` / `--codex-port` / `--opencode-port` | 私有端口，Hub 默认 `24771` / `24772` / `24773`，远程 Runner 默认 `24780` / `24781` / `24782` |
| `--tls` / `--public-host` | Hub 原生 TLS 及附加域名 |
| `--public-origin` | 可选，Hub 首次安装时允许的浏览器 Origin，多个地址用逗号分隔，例如 `https://hub.example.com:8443` |
| `--hub-url` / `--runner-id` / `--runner-token-file` / `--hub-ca` | Runner 首装配置 |
| `--yes` | 自动确认升级 |
| `--non-interactive` | 无人值守首装，Runner 需提供 Hub 地址和令牌文件。使用私有 CA 时另传 `--hub-ca` |
| `--no-start` | 只准备部署文件，跳过本次启动和自启注册 |
| `--allow-root` | 明确允许以 root 用户安装 Hub |

## 安装目录与服务管理

- Linux/macOS 默认目录为 `${XDG_DATA_HOME:-$HOME/.local/share}/aiveos/hub` 与 `${XDG_DATA_HOME:-$HOME/.local/share}/aiveos/runner`。
- Windows 默认目录为 `%LOCALAPPDATA%\aiveos\hub` 与 `%LOCALAPPDATA%\aiveos\runner`。
- 安装根的 `aiveos.env` 保存配置，`data/` 保存状态和日志，`manager/` 保存独立升级管理器，`releases/` 保存应用版本，`active-release.json` 记录当前版本。运行依赖按指纹在安装目录中缓存。
- 自动安装的 Node.js 缓存在用户数据目录的 `aiveos/runtime/` 中，PM2 安装在各实例的 `manager/tools/` 中。Linux/macOS 新终端可执行 `export PATH="$HOME/.local/bin:$PATH"` 使用自动安装的 Node.js。

一键安装启动服务后自动注册自启，并显示开机或登录启动状态。已有安装可用原账户再次执行安装命令，确认升级后补注册。各平台的启动条件和日志位置见 [开机自启](pm2-release.md#开机自启)。

## 常见问题

| 现象 | 检查方式 |
| --- | --- |
| 安装脚本下载返回 HTTP `404` | 在 [GitHub Releases](https://github.com/aiveos-app/aiveos/releases) 确认对应渠道已发布，正式版使用默认地址，主分支开发版使用 `download/latest`。维护者可查看 [发布流程](releasing.md)。 |
| 提示 `Interactive input is unavailable` | 在具备交互能力的终端运行。自动升级使用 `--yes`，Runner 无人值守首装使用 `--non-interactive`、`--hub-url` 与 `--runner-token-file` 等选项。 |
| 端口已被使用 | 首次安装时未指定的默认端口会自动避让。如显式指定的端口被占用，通过 `--port`、`--runner-port`、`--codex-port`、`--opencode-port` 选择可用且互不重复的端口。升级使用原有端口。 |
| Nginx 反向代理后首页可访问，但 JS/CSS 返回 `403` | 检查请求响应是否为 `origin_not_allowed`，按 [Nginx 部署配置](hub-tls.md#3-公网由-nginx-提供-tls) 核对代理请求头、信任代理设置及可选的 Origin 白名单，然后重启 Hub。 |
| 依赖安装或构建失败 | 检查 GitHub、npm registry、Node.js 下载源的网络连通性及系统构建工具链。 |
| Runner 已启动但在 Hub 中显示离线 | 确认 Hub 地址能从 Runner 访问、连接令牌有效、HTTPS 证书受信任，按 [PM2 部署](pm2-release.md) 查看 Runner 日志。 |
