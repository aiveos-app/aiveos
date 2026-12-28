# PM2 服务管理与开机自启

一键安装（[quick-install.md](quick-install.md)）会下载预编译应用包与独立管理器，由内置 PM2 托管服务并自动注册开机自启。

## 安装目录布局

```text
<install>/
  manager/              独立安装与升级管理器（含专用 PM2）
  releases/             各版本预编译应用与指纹缓存依赖
  data/                 会话、Runner 配置、证书、日志（data/logs/）及代理运行时
  aiveos.env            持久化环境变量与端口配置
  ecosystem.config.cjs  PM2 启动配置
  active-release.json   当前生效版本与回滚记录
```

- Hub 与远程 Runner 共用同一应用包；安装时自动复用或下载 Node.js 24 与锁定依赖，支持 GitHub / Gitee 与国内镜像自动回退。默认端口与避让规则见 [quick-install.md](quick-install.md#4-默认端口与常用参数)。

## 常用 PM2 命令

请使用**安装时的系统用户**执行。以下以默认 Hub 为例；管理远程 Runner 时将目录末尾 `hub` 改为 `runner`，应用名改为 `aiveos-runner`。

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

> 若终端找不到 `node`，请将自动下载的 Node.js 目录（Windows 为 `%LOCALAPPDATA%\aiveos\runtime\`）加入 `PATH`，或直接查看 `<install>/data/logs/` 下的日志文件。

## 开机自启机制

一键安装启动成功后自动注册自启（传 `--no-start` 可跳过），重跑安装命令并确认升级可补注册或刷新配置；自启日志位于 `data/logs/startup.log`。

| 平台 | 注册方式与触发时机 |
|---|---|
| **Windows** | 任务计划程序注册开机启动（S4U）并补充登录检查；若拒绝开机任务则降级为登录启动 |
| **Linux** | root 使用系统级 systemd 开机启动；普通用户使用 systemd user 服务（启用 linger 可登录前启动） |
| **macOS** | root 使用 LaunchDaemon 开机启动；普通用户使用 LaunchAgent 登录后启动 |

## 升级与回滚

网页升级见 [app-update.md](app-update.md)，命令行升级只需重跑原安装命令；管理器在切换健康检查失败时自动恢复上一可用版本，保留配置与数据。发布流程见 [releasing.md](releasing.md)。
