# 预编译应用包与独立管理器

首次安装与升级使用 [一键安装命令](quick-install.md)。GitHub Actions 提前编译 AiveOS，发布共享应用包、独立管理器包、安装入口和发布清单。

## 安装布局

```text
<install>/
  manager/              独立安装与升级管理器
  releases/             每个版本的预编译应用
  data/                 会话、Runner 配置、证书、日志及代理运行时
  aiveos.env        持久配置
  ecosystem.config.cjs  PM2 启动配置
  active-release.json   当前版本及恢复信息
```

运行依赖按指纹缓存在安装目录。管理器在新版本准备时复用匹配的依赖环境，依赖变化时按锁定版本安装。用户机器从官方 Node.js 与 npm 源获取运行环境。

## Hub 与 Runner

Hub 和远程 Runner 使用同一份预编译应用包。首次安装由角色安装入口完成配置，Hub 默认监听 `24770` 并启动本机 Runner（私有服务 `24771`，Codex / OpenCode 默认 `24772` / `24773`）。远程 Runner 私有服务默认 `24780`，Codex / OpenCode 默认 `24781` / `24782`，输入 Hub 地址与连接令牌后主动连接 Hub。

未显式指定的默认端口被占用时，安装器会在 `24770–24999` 范围内寻找可用端口。显式指定的端口必须空闲且互不重复。实际端口写入 `aiveos.env` 并在升级时保留。管理器的本机健康检查绕过网络代理，服务配置中合并已有 `NO_PROXY` / `no_proxy` 和回环地址。可在 [安装指南](quick-install.md) 中查看 Linux/macOS 与 Windows 命令、TLS 及自定义参数。

## 管理服务

使用安装时的用户管理 PM2。每个实例的 PM2 CLI 位于安装目录的 `manager/tools/` 中。Linux/macOS 使用独立 `PM2_HOME`，Windows 沿用安装时的 `PM2_HOME`。以下以默认 Hub 为例，管理远程 Runner 时将目录末尾的 `hub` 改为 `runner`，服务名称改为 `aiveos-runner`。

**Linux / macOS**

```sh
install_dir="${XDG_DATA_HOME:-$HOME/.local/share}/aiveos/hub"
export PATH="$HOME/.local/bin:$PATH"
export PM2_HOME="$install_dir/manager/pm2"
pm2_cli="$install_dir/manager/tools/lib/node_modules/pm2/bin/pm2"
node "$pm2_cli" status
node "$pm2_cli" logs aiveos --lines 50
```

**Windows PowerShell**

```powershell
$installDir = Join-Path $env:LOCALAPPDATA 'aiveos\hub'
$pm2Cli = Join-Path $installDir 'manager\tools\node_modules\pm2\bin\pm2'
$env:PM2_HOME = node -p 'require(process.argv[1]).apps[0].env.PM2_HOME' (Join-Path $installDir 'ecosystem.config.cjs')
node $pm2Cli status
node $pm2Cli logs aiveos --lines 50
```

如果新终端无法找到 Node.js，请将实际安装的 Node.js 目录加入 PATH。Windows 自动下载的 Node.js 位于 `%LOCALAPPDATA%\aiveos\runtime\` 下。也可以直接查看安装目录中 `data/logs/` 下的服务日志。自定义目录、PM2 名称及端口以首次安装时的参数为准。

## 开机自启

一键安装在服务启动成功后注册自启，沿用安装账户、Node.js 路径和 `PM2_HOME`。启动入口根据当前安装的版本和配置拉起对应实例。社区版 Hub、社区版 Runner 和 Hosted Runner 适用同一流程。

| 平台 | 启动时机 |
| --- | --- |
| Windows | 任务计划程序注册开机启动，并在安装账户登录时检查服务是否已启动。若系统拒绝注册开机任务，会尝试保留登录启动。开机任务使用 S4U，需要本地可访问的程序和配置路径。 |
| Linux | root 安装由系统级 systemd 服务开机启动。普通用户由 systemd 用户服务启动，启用 linger 后可在登录前启动，否则在用户登录后启动。 |
| macOS | root 安装由 LaunchDaemon 开机启动，普通用户由 LaunchAgent 在安装账户登录后启动。 |

安装器会显示开机启动、登录启动或注册失败。已有安装可在原账户下重跑对应安装命令并确认升级，以补注册或刷新自启配置。传入 `--no-start` 会跳过本次启动和注册。自启入口的运行日志位于安装目录的 `data/logs/startup.log`。

## 升级与恢复

网页升级入口见 [应用在线升级](app-update.md)。命令行可重复执行安装命令并确认升级。管理器保留用户配置、数据与前一个可用应用版本，通过健康检查确认切换成功，发生故障时恢复旧版本。

维护者的发布、资产清单和校验说明见 [版本与发布](releasing.md)。
